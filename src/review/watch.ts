/**
 * 复习监听器（2026-12-04 重做）
 *
 * 只做「Obsidian 事件 → 自动加入动作」的翻译，不再自己读写设置数组：
 *  - 新建笔记：按目录策略（自动加入 / 先问我 / 只提醒）处理，3 秒合并一批；
 *  - 删除计划内笔记：确认「是否同步移除复习记录」，移除时写例外记录；
 *  - 改名 / 移动：文件跟计划、例外一起改道；目录整体跟配置、计划、例外一起改道；
 *    从目录外移进监控目录，按「新建」处理（原来漏了这条，拖进去不生效）；
 *  - 目录被删：停止监控它（含子目录），复习记录保留，不做静默删除。
 *
 * 依赖方向：配置与动作在 auto/，这里只订事件；UI 刷新延迟解析，避免环。
 */
import { TFolder, type App, type TAbstractFile } from 'obsidian';
import { isUnderFolder as isUnderFolderCore, stripMdExt } from '../core/utils';
import { notice, notifySaveError, notifyUndo, notify } from '../core/notice';
import { openFlowDialog } from '../core/flow-dialog';
import { tryGetSettings } from '../core/settings-provider';
import { ReviewDataManager } from './data';
import { notePathOfItem } from './item-path';
import { openAddToReviewFlow, pickFolderNotes } from './add-flow';
import { t } from '../i18n/strings';
import {
  commitAutoConfig,
  recordAutoAdded,
  addManualExclusions,
} from './auto/auto-actions';
import {
  addExclusionsToConfig,
  dropOutOfScopeExclusions,
  effectivePolicy,
  folderBaseName,
  folderOfPath,
  isExcluded,
  readAutoConfig,
  removeFolderFromConfig,
  renameExclusionInConfig,
  renameFolderInConfig,
  type AutoConfig,
  type AutoFolder,
} from './auto/auto-config';

/** 目录边界判定：path 恰为 folder 或位于其下（递归语义；core isUnderFolder 转发壳） */
export function isUnderFolder(folder: string, path: string): boolean {
  return isUnderFolderCore(folder, path);
}

/** ticket 100：自动加入提醒合并窗口（3 秒；测试可注入短值） */
export let REVIEW_AUTO_ADD_MERGE_MS = 3000;
export function __setAutoAddMergeMsForTests(ms: number): void {
  REVIEW_AUTO_ADD_MERGE_MS = ms;
}

/** ticket n2：改名通知合并窗口（3 秒；批量重命名只弹一条；测试可注入短值） */
export let RENAME_MERGE_MS = 3000;
export function __setRenameMergeMsForTests(ms: number): void {
  RENAME_MERGE_MS = ms;
}

/** 目录类事件：真 TFolder，或测试/总线里只有 children 的鸭子对象 */
function isFolderLike(file: TAbstractFile): boolean {
  return file instanceof TFolder || Array.isArray((file as unknown as { children?: unknown[] }).children);
}

function isMarkdown(file: TAbstractFile): boolean {
  return (file as unknown as { extension?: unknown }).extension === 'md';
}

export class ReviewWatcher {
  app: App;
  dataManager: ReviewDataManager;

  /** 删除确认防抖缓冲（多文件删除合并为一次确认） */
  private deleteQueue: string[] = [];
  private deleteTimer: number | null = null;
  /** 新笔记合并缓冲（3 秒窗口收集，按目录分批处理） */
  private autoAddQueue: string[] = [];
  private autoAddTimer: number | null = null;
  /** 改名通知合并缓冲 */
  private renameQueue: string[] = [];
  private renameTimer: number | null = null;
  /** 目录刚改名/移动后的一小段静默期：Obsidian 会给目录里的文件补发 create，
   *  不挡掉的话「把文件夹改个名」会被当成一次批量新建（真机踩到）。 */
  private quietFolders = new Map<string, number>();
  /** 整个目录搬进监控范围后的补扫定时器（等 Obsidian 把子文件索引搬完再扫） */
  private adoptTimers = new Set<number>();

  constructor(app: App, dataManager: ReviewDataManager) {
    this.app = app;
    this.dataManager = dataManager;
  }

  private cfg(): AutoConfig {
    return readAutoConfig(tryGetSettings());
  }

  /** 当前配置里这条路径归谁管（暂停的目录也算归属，只是不处理） */
  private folderOf(path: string): AutoFolder | null {
    return folderOfPath(this.cfg(), path);
  }

  isWatched(path: string): boolean {
    return this.folderOf(path) !== null;
  }

  isExcluded(path: string): boolean {
    return isExcluded(this.cfg(), path);
  }

  /** vault create：监控目录内新建 md → 按该目录策略处理；一次多篇走 3 秒合并 */
  async onVaultCreate(file: TAbstractFile): Promise<void> {
    if (!isMarkdown(file)) return;
    if (this.isQuietFolder(file.path)) return;
    const folder = this.folderOf(file.path);
    if (!folder || folder.paused) return;
    if (isExcluded(this.cfg(), file.path)) return;
    this.queueCreate(file.path);
  }

  private queueCreate(path: string): void {
    if (!this.autoAddQueue.includes(path)) this.autoAddQueue.push(path);
    if (this.autoAddTimer) return;
    this.autoAddTimer = window.setTimeout(() => {
      this.autoAddTimer = null;
      const batch = this.autoAddQueue;
      this.autoAddQueue = [];
      if (!batch.length) return;
      void this.flushCreated(batch).catch((e) => console.error('监听加入复习出错:', e));
    }, REVIEW_AUTO_ADD_MERGE_MS);
  }

  /** 一批新建：先按盘上计划过滤，再按目录分组，最后按各自策略处理 */
  private async flushCreated(batch: readonly string[]): Promise<void> {
    const cfg = this.cfg();
    const items = await this.dataManager.loadItems();
    /* 计划里存的是 `note:<path>`（选段还带范围），比较前先还原成笔记路径 */
    const planned = new Set(items.map((i) => notePathOfItem(i)).filter((p): p is string => p !== null));
    const groups = new Map<string, string[]>();
    for (const path of batch) {
      if (planned.has(path)) continue;
      if (isExcluded(cfg, path)) continue;
      /* 目录改名可能先把子文件的 create 排进队列、rename 事件后到；出队时再挡一次 */
      if (this.isQuietFolder(path)) continue;
      const folder = folderOfPath(cfg, path);
      if (!folder || folder.paused) continue;
      const list = groups.get(folder.id) ?? [];
      list.push(path);
      groups.set(folder.id, list);
    }
    for (const [folderId, paths] of groups) {
      const folder = cfg.folders.find((f) => f.id === folderId);
      if (!folder || !paths.length) continue;
      await this.handleNewNotes(folder, paths);
    }
  }

  /** 三种策略：直接进流程 / 先问一次 / 只提醒（可点开清单） */
  private async handleNewNotes(folder: AutoFolder, paths: string[]): Promise<void> {
    const cfg = this.cfg();
    const policy = effectivePolicy(cfg, folder);
    const n = paths.length;
    if (policy === 'auto') {
      await this.openFlowFor(folder.id, paths);
      return;
    }
    if (policy === 'ask') {
      notify(t('watch.autoAsk', { folder: folderBaseName(folder.path) || folder.path, n }), {
        type: 'info',
        duration: 15000,
        dedupeKey: `auto-ask:${folder.id}`,
        actions: [
          { label: t('watch.autoAskJoin'), onClick: () => void this.openFlowFor(folder.id, paths) },
          {
            label: t('watch.autoAskIgnore'),
            onClick: () => {
              void addManualExclusions(paths).then(() => notice(t('watch.autoIgnored', { n }), 'info'));
            },
          },
        ],
      });
      return;
    }
    notify(t('watch.autoNotify', { folder: folderBaseName(folder.path) || folder.path, n }), {
      type: 'info',
      duration: 15000,
      dedupeKey: `auto-notify:${folder.id}`,
      action: {
        label: t('watch.autoNotifyView'),
        onClick: () => {
          void (async () => {
            const picked = await pickFolderNotes(folder.path, paths);
            if (picked?.length) await this.openFlowFor(folder.id, picked);
          })().catch((e) => console.error('监听待办打开失败:', e));
        },
      },
    });
  }

  private async openFlowFor(folderId: string, paths: readonly string[]): Promise<void> {
    await openAddToReviewFlow(
      this.app,
      { kind: 'notes', paths, from: 'watch' },
      { onAdded: (res) => void recordAutoAdded(folderId, res.added) },
    );
  }

  /** vault delete：计划内文件 → 防抖合并确认；目录 → 停止监控（记录保留） */
  onVaultDelete(file: TAbstractFile): void {
    if (isFolderLike(file)) {
      void this.handleFolderDelete(file.path).catch((e) => console.error('监听目录删除处理出错:', e));
      return;
    }
    if (!isMarkdown(file)) return;
    /* 原生 delete 与总线 md-deleted 可能同发同一条；队列去重，否则确认窗里的
       篇数会翻倍、removeItems 也会对同一路径跑两遍。 */
    if (!this.deleteQueue.includes(file.path)) this.deleteQueue.push(file.path);
    if (this.deleteTimer) return;
    this.deleteTimer = window.setTimeout(() => {
      this.deleteTimer = null;
      const batch = this.deleteQueue;
      this.deleteQueue = [];
      if (!batch.length) return;
      void this.confirmDelete(batch).catch((e) => console.error('监听删除确认出错:', e));
    }, 300);
  }

  private async confirmDelete(batch: readonly string[]): Promise<void> {
    /* 合并窗口内只读一次盘：旧写法每个 delete 事件都 loadItems，批量删除
       （同步删目录/多选删）会排 N 次全文件读；不在计划内的路径在这里丢弃。 */
    const items = await this.dataManager.loadItems();
    const inPlan = batch.filter((p) => items.some((i) => notePathOfItem(i) === p));
    if (!inPlan.length) return;
    const n = inPlan.length;
    const firstName = stripMdExt((inPlan[0] || '').split('/').pop() || '');
    const v = await openFlowDialog({
      title: n > 1 ? t('watch.deleteTitleN', { n }) : t('watch.deleteTitle'),
      message: n > 1 ? t('watch.deleteBodyN', { n }) : t('watch.deleteBodyOne', { name: firstName }),
      actions: [
        { label: t('watch.keep'), value: 'cancel' },
        // 危险主动作：焦点反落「保留」，Enter 不会误删
        { label: t('watch.remove'), value: 'ok', cta: true, danger: true },
      ],
    });
    if (v !== 'ok') {
      void this.refresh();
      return;
    }
    const cur = await this.dataManager.loadItems();
    const removed = cur.filter((i) => {
      const notePath = notePathOfItem(i);
      return notePath !== null && inPlan.includes(notePath);
    });
    await this.dataManager.removeItems(inPlan);
    /* 仅监控目录内的删除写例外（防自动加回；目录外的删除没有自动加入风险） */
    const cfg = this.cfg();
    const watched = inPlan.filter((p) => folderOfPath(cfg, p) !== null);
    const before = new Set(cfg.excluded.map((e) => e.path));
    if (watched.length) await commitAutoConfig((c) => addExclusionsToConfig(c, watched, 'delete'));
    const added = watched.filter((p) => !before.has(p));
    notifyUndo(t('watch.removed', { n }), () => {
      void (async () => {
        try {
          for (const item of removed) await this.dataManager.restoreItem(item);
          if (added.length) {
            await commitAutoConfig((c) => {
              let next = c;
              for (const path of added) next = { ...next, excluded: next.excluded.filter((e) => e.path !== path) };
              return next;
            });
          }
          await this.refresh();
        } catch (e) {
          notifySaveError(e, t('watch.restored'));
        }
      })();
    });
    await this.refresh();
  }

  private async handleFolderDelete(path: string): Promise<void> {
    const cfg = this.cfg();
    const gone = cfg.folders.filter((f) => isUnderFolder(path, f.path));
    if (!gone.length) {
      /* 不是监控目录，但可能是例外记录的旧家；顺手清掉，避免悬空记录堆着 */
      const under = cfg.excluded.filter((e) => isUnderFolder(path, e.path));
      if (under.length) {
        await commitAutoConfig((c) => ({ ...c, excluded: c.excluded.filter((e) => !isUnderFolder(path, e.path)) }));
      }
      return;
    }
    await commitAutoConfig((c) => gone.reduce((acc, f) => removeFolderFromConfig(acc, f.id).config, c));
    notice(t('watch.folderRemoved', { folder: folderBaseName(path) || path }), 'info');
  }

  private isQuietFolder(path: string): boolean {
    const now = Date.now();
    for (const [prefix, until] of this.quietFolders) {
      if (until <= now) this.quietFolders.delete(prefix);
      else if (isUnderFolder(prefix, path)) return true;
    }
    return false;
  }

  /** vault rename：文件与目录都跟；计划、例外、配置三处一起改道 */
  onVaultRename(file: TAbstractFile, oldPath: string): void {
    void (async () => {
      if (oldPath === file.path) return;
      if (isFolderLike(file)) {
        /* 先落静默期再等异步落盘：目录里文件的 create 紧随 rename 事件 */
        this.quietFolders.set(file.path, Date.now() + 4000);
        await this.handleFolderRename(oldPath, file.path);
        return;
      }
      if (!isMarkdown(file)) return;
      await this.handleFileRename(file, oldPath);
    })().catch((e) => console.error('监听改名处理出错:', e));
  }

  private async handleFolderRename(oldPath: string, newPath: string): Promise<void> {
    const cfg = this.cfg();
    /* 三种身份分开判断：
       - watched：被监控目录自己（或在它下面的子目录）改名 → 配置路径要改；
       - insideWatched：只是监控目录里的普通子目录改名 → 配置不用改，但计划/例外路径要跟；
       - targetWatched：从监控外整个搬进来 → 里面的笔记按新建处理。
       旧写法只看 watched/hasEx，子目录改名会漏掉复习条目路径，子目录搬进来则完全不触发。 */
    const watched = cfg.folders.some((f) => isUnderFolder(oldPath, f.path));
    const hasEx = cfg.excluded.some((e) => isUnderFolder(oldPath, e.path));
    const insideWatched = cfg.folders.some((f) => isUnderFolder(f.path, oldPath));
    const targetWatched = cfg.folders.some((f) => isUnderFolder(f.path, newPath));
    if (!watched && !hasEx && !insideWatched && !targetWatched) return;
    if (watched || hasEx) await commitAutoConfig((c) => renameFolderInConfig(c, oldPath, newPath));
    const moved = await this.dataManager.updateFolderPath(oldPath, newPath);
    if (watched) {
      notice(t('watch.folderRenamed', { n: moved }), 'success');
      await this.refresh();
    } else if (moved) {
      await this.refresh();
    }
    if (targetWatched && !insideWatched) {
      /* 整个目录搬进监控范围：Obsidian 只会补发子文件 rename，且被静默期挡掉。
         等索引搬完、静默期过去再主动扫一遍，把里面的 md 当新建处理。 */
      this.scheduleAdoptMovedFolder(newPath);
    }
  }

  private scheduleAdoptMovedFolder(path: string): void {
    const timer = window.setTimeout(() => {
      this.adoptTimers.delete(timer);
      void this.adoptMovedFolder(path).catch((e) => console.error('目录搬入补扫出错:', e));
    }, 4200);
    this.adoptTimers.add(timer);
  }

  /** 静默期结束后扫一次新搬入的目录：只处理没进计划、没被排除的笔记 */
  private async adoptMovedFolder(path: string): Promise<void> {
    const cfg = this.cfg();
    if (!cfg.folders.some((f) => isUnderFolder(f.path, path))) return;
    if (!this.app.vault.getAbstractFileByPath(path)) return;
    const paths = this.app.vault
      .getMarkdownFiles()
      .map((f) => f.path)
      .filter((p) => isUnderFolder(path, p));
    if (paths.length) await this.flushCreated(paths);
  }

  private async handleFileRename(file: TAbstractFile, oldPath: string): Promise<void> {
    /* 目录整体改名时 Obsidian 会为每个子文件补发 rename；路径已由
       updateFolderPath 统一改道，再逐条跑会误报「新路径已存在」 */
    if (this.isQuietFolder(file.path)) return;
    const before = this.cfg();
    const wasExcluded = isExcluded(before, oldPath);
    if (wasExcluded) {
      await commitAutoConfig((c) => dropOutOfScopeExclusions(renameExclusionInConfig(c, oldPath, file.path)));
    }
    const items = await this.dataManager.loadItems();
    const planned = items.some((i) => notePathOfItem(i) === oldPath);
    if (planned) {
      const updated = await this.dataManager.updateFilePath(oldPath, file.path, stripMdExt(file.name));
      if (!updated) {
        // F11：新路径已被另一条目占用 → 条目悬挂旧路径成删除线，给人话提示而非静默
        notice(t('watch.pathExists'));
        return;
      }
      await this.refresh(); // 列表自动更新（即时）
      this.renameQueue.push(stripMdExt(file.name));
      this.scheduleRenameNotice();
    }
    /* 从监控目录外移进来 = 新笔记（原来只认 create，拖进来不生效） */
    const after = this.cfg();
    const source = folderOfPath(before, oldPath);
    const target = folderOfPath(after, file.path);
    if (!planned && !wasExcluded && !source && target && !target.paused && !isExcluded(after, file.path)) {
      this.queueCreate(file.path);
    }
  }

  private scheduleRenameNotice(): void {
    if (this.renameTimer) return;
    this.renameTimer = window.setTimeout(() => {
      this.renameTimer = null;
      const batch = this.renameQueue;
      this.renameQueue = [];
      if (!batch.length) return;
      const shown = batch.slice(0, 3).join('、');
      const tail = batch.length > 3 ? t('watch.andMore', { n: batch.length - 3 }) : '';
      notice(
        batch.length > 1 ? t('watch.pathsUpdated', { n: batch.length, shown, tail }) : t('watch.pathsUpdatedShort'),
        'success'
      );
    }, RENAME_MERGE_MS);
  }

  /** 计划面板 + 文件树染色刷新（失败不影响已经落定的数据） */
  private async refresh(): Promise<void> {
    const { uiManager } = await import('./index');
    await uiManager?.refreshPanel();
    const { reviewApp } = await import('./app');
    await reviewApp.applyReviewStyles(this.app);
  }

  /** 卸载清理（定时器/缓冲） */
  destroy(): void {
    if (this.deleteTimer) {
      window.clearTimeout(this.deleteTimer);
      this.deleteTimer = null;
    }
    this.deleteQueue = [];
    if (this.autoAddTimer) {
      window.clearTimeout(this.autoAddTimer);
      this.autoAddTimer = null;
    }
    this.autoAddQueue = [];
    if (this.renameTimer) {
      window.clearTimeout(this.renameTimer);
      this.renameTimer = null;
    }
    this.renameQueue = [];
    this.quietFolders.clear();
    for (const timer of this.adoptTimers) window.clearTimeout(timer);
    this.adoptTimers.clear();
  }
}
