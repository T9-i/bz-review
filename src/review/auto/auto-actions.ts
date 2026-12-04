/* ============================================================
 * 自动加入 · 动作层（2026-12-04 重做）
 *
 * 所有「改变监控配置」的动作都从这里走，顺序固定：
 *   读当前配置 → 算出下一版 → 用户确认（需要的话）→ 一次提交 → 广播。
 * 这样设置页、后台监听、文件树样式看到的是同一份状态，不会各算各的。
 *
 * 这一层可以有弹窗、通知与磁盘写入；纯计算全在 auto-config.ts。
 * ========================================================== */
import { TFolder, type App } from 'obsidian';
import { notice } from '../../core/notice';
import { openFlowDialog } from '../../core/flow-dialog';
import { pickFolderNative } from '../../core/folder-pick';
import { emitDomainEvent } from '../../core/domain-bus';
import { getSettings, saveSettings } from '../../core/settings-provider';
import { t } from '../../i18n/strings';
import { isUnderFolder } from '../../core/utils';
import type { ReviewDataManager } from '../data';
import { notePathOfItem } from '../item-path';
import { openAddToReviewFlow, pickFolderNotes } from '../add-flow';
import {
  addExclusionsToConfig,
  addFolderToConfig,
  AUTO_CONFIG_VERSION,
  clearOrphanExclusionsFromConfig,
  effectivePolicy,
  folderOfPath,
  isExcluded,
  legacyFieldsOf,
  normalizeFolderPath,
  readAutoConfig,
  recordFolderAdds,
  removeExclusionFromConfig,
  removeFolderFromConfig,
  renameFolderInConfig,
  setFolderPausedInConfig,
  setFolderPolicyInConfig,
  type AutoConfig,
  type AutoFolderPolicy,
  type AutoPolicy,
} from './auto-config';
import { policyLabel } from './auto-format';

/** 配置变化广播：设置页据此重画整块，组头摘要跟着刷新 */
export const AUTO_CHANGED = 'review:auto-changed';

/** 读当前生效配置（新字段缺失时按旧字段迁移，不写盘） */
export function currentAutoConfig(): AutoConfig {
  return readAutoConfig(getSettings());
}

/** 唯一写入口：改内存 → 落盘 → 广播；返回落定后的配置 */
export async function commitAutoConfig(mutate: (cfg: AutoConfig) => AutoConfig): Promise<AutoConfig> {
  const settings = getSettings();
  const next = mutate(readAutoConfig(settings));
  settings.reviewAutoFolders = next.folders;
  settings.reviewAutoPolicy = next.policy;
  settings.reviewAutoExcluded = next.excluded;
  settings.reviewAutoVersion = AUTO_CONFIG_VERSION;
  /* 旧字段镜像：降级回旧版本仍能读到目录和例外（2026-12-04 迁移期保留） */
  const legacy = legacyFieldsOf(next);
  settings.reviewWatchedFolders = legacy.reviewWatchedFolders;
  settings.reviewExcludedNotes = legacy.reviewExcludedNotes;
  await saveSettings();
  emitDomainEvent(AUTO_CHANGED, next);
  return next;
}

/** 目录下所有笔记（含子目录），顺序按路径 */
function markdownUnder(app: App, folderPath: string): string[] {
  return app.vault
    .getMarkdownFiles()
    .map((f) => f.path)
    .filter((p) => isUnderFolder(folderPath, p));
}

/** 还没进复习、也没被排除的候选（「收编现有笔记」用） */
export async function pendingNotesForFolder(
  app: App,
  dataManager: ReviewDataManager,
  folderPath: string,
): Promise<string[]> {
  const cfg = currentAutoConfig();
  const items = await dataManager.loadItems();
  const planned = new Set(items.map((i) => notePathOfItem(i)).filter((p): p is string => p !== null));
  return markdownUnder(app, folderPath).filter((p) => !planned.has(p) && !isExcluded(cfg, p));
}

/**
 * 添加监控目录：先问存量怎么处理，再一次性写入。
 * 无存量时直接加入；取消对话框 = 零改动。
 */
export async function addWatchedFolder(app: App, dataManager: ReviewDataManager, rawPath: string): Promise<boolean> {
  const path = normalizeFolderPath(rawPath);
  if (!path) {
    notice(t('settings.auto.addRoot'), 'warning');
    return false;
  }
  const cfg = currentAutoConfig();
  if (cfg.folders.some((f) => f.path === path)) {
    notice(t('settings.auto.addExists'), 'info');
    return false;
  }
  const target = app.vault.getAbstractFileByPath(path);
  if (!(target instanceof TFolder)) {
    notice(t('settings.auto.addMissing'), 'warning');
    return false;
  }
  const candidates = await pendingNotesForFolder(app, dataManager, path);
  let choice = 'watch';
  if (candidates.length > 0) {
    const v = await openFlowDialog({
      title: t('settings.auto.addTitle'),
      message: t('settings.auto.addBody', {
        folder: path,
        n: candidates.length,
        policy: policyLabel(cfg.policy),
      }),
      actions: [
        { label: t('common.cancel'), value: 'cancel' },
        { label: t('settings.auto.addWatch'), value: 'watch' },
        { label: t('settings.auto.addIntake', { n: candidates.length }), value: 'intake', cta: true },
      ],
    });
    if (v !== 'watch' && v !== 'intake') return false;
    choice = v;
  }
  const next = await commitAutoConfig((c) => addFolderToConfig(c, path).config);
  const folder = folderOfPath(next, path);
  notice(t(candidates.length ? 'settings.auto.addedNotice' : 'settings.auto.addedNoNotes', { folder: path }), 'success');
  if (choice === 'intake' && folder) await openIntakeForFolder(app, dataManager, folder.id, candidates);
  return true;
}

/** 收编一个目录里已有的笔记：勾选 → 统一制卡；只统计真正入库的篇数 */
export async function openIntakeForFolder(
  app: App,
  dataManager: ReviewDataManager,
  folderId: string,
  candidates?: readonly string[],
): Promise<void> {
  const cfg = currentAutoConfig();
  const folder = cfg.folders.find((f) => f.id === folderId);
  if (!folder) return;
  const list = candidates ? [...candidates] : await pendingNotesForFolder(app, dataManager, folder.path);
  if (!list.length) {
    notice(t('settings.auto.intakeNone'), 'info');
    return;
  }
  const picked = await pickFolderNotes(folder.path, list);
  if (picked === null) {
    /* 目录已经加进监控了，只是这次没有收编；把话说清楚，别让人以为白加 */
    notice(t('settings.auto.intakeCancelled'), 'info');
    return;
  }
  if (!picked.length) {
    notice(t('settings.auto.intakeNonePicked'), 'info');
    return;
  }
  await openAddToReviewFlow(
    app,
    { kind: 'notes', paths: picked, from: 'watch' },
    { onAdded: (res) => void recordAutoAdded(folderId, res.added) },
  );
}

/** 移除监控：先讲清楚三件事，再提交；可另选连同复习记录一起删 */
export async function removeWatchedFolderAction(
  dataManager: ReviewDataManager,
  folderId: string,
): Promise<void> {
  const cfg = currentAutoConfig();
  const folder = cfg.folders.find((f) => f.id === folderId);
  if (!folder) return;
  const items = await dataManager.loadItems();
  /* 同一篇的多个选段只算一篇、只删一遍；计划钥匙先还原成笔记路径 */
  const underSet = new Set<string>();
  for (const item of items) {
    const notePath = notePathOfItem(item);
    if (notePath && isUnderFolder(folder.path, notePath)) underSet.add(notePath);
  }
  const under = [...underSet].sort();
  const exclusions = cfg.excluded.filter((e) => e.folderId === folderId).length;
  const actions = [
    { label: t('common.cancel'), value: 'cancel' },
    { label: t('settings.auto.remove'), value: 'remove', danger: true },
  ];
  if (under.length) {
    actions.push({ label: t('settings.auto.removePurge', { n: under.length }), value: 'purge', danger: true });
  }
  const v = await openFlowDialog({
    title: t('settings.auto.removeTitle'),
    message: t('settings.auto.removeBody', {
      folder: folder.path,
      n: under.length,
      m: exclusions,
    }),
    actions,
  });
  if (v !== 'remove' && v !== 'purge') return;
  await commitAutoConfig((c) => removeFolderFromConfig(c, folderId).config);
  if (v === 'purge' && under.length) await dataManager.removeItems(under);
  notice(v === 'purge' ? t('settings.auto.removedPurged', { n: under.length }) : t('settings.auto.removed', { folder: folder.path }), 'success');
}

/** 目录被改名/移动后找不到时：重新指一个目录（配置与复习记录一起改道） */
export async function relocateFolderAction(app: App, dataManager: ReviewDataManager, folderId: string): Promise<void> {
  const cfg = currentAutoConfig();
  const folder = cfg.folders.find((f) => f.id === folderId);
  if (!folder) return;
  const picked = await pickFolderNative(app, { title: t('settings.auto.relocateTitle'), mode: 'single' });
  const next = normalizeFolderPath(picked[0]);
  if (!next || next === folder.path) return;
  if (cfg.folders.some((f) => f.id !== folder.id && f.path === next)) {
    notice(t('settings.auto.addExists'), 'info');
    return;
  }
  await commitAutoConfig((c) => renameFolderInConfig(c, folder.path, next));
  await dataManager.updateFolderPath(folder.path, next);
  notice(t('settings.auto.relocated', { folder: next }), 'success');
}

export async function setGlobalPolicy(policy: AutoPolicy): Promise<void> {
  await commitAutoConfig((c) => ({ ...c, policy }));
}

export async function setFolderPolicy(folderId: string, policy: AutoFolderPolicy): Promise<void> {
  await commitAutoConfig((c) => setFolderPolicyInConfig(c, folderId, policy));
}

export async function toggleFolderPaused(folderId: string): Promise<void> {
  const cfg = currentAutoConfig();
  const folder = cfg.folders.find((f) => f.id === folderId);
  if (!folder) return;
  const next = await commitAutoConfig((c) => setFolderPausedInConfig(c, folderId, !folder.paused));
  const fresh = next.folders.find((f) => f.id === folderId);
  notice(t(fresh?.paused ? 'settings.auto.pausedNotice' : 'settings.auto.resumedNotice', { folder: folder.path }), 'info');
}

export async function restoreExclusion(path: string): Promise<void> {
  await commitAutoConfig((c) => removeExclusionFromConfig(c, path));
  notice(t('settings.auto.exRestored', { name: path.split('/').pop()?.replace(/\.md$/i, '') || path }), 'success');
}

/** 写一条手动例外（「先问我」里的「不加入」、以及将来的右键忽略共用） */
export async function addManualExclusion(path: string): Promise<void> {
  await commitAutoConfig((c) => addExclusionsToConfig(c, [path], 'manual'));
}

/** 批量写手动例外（一次落盘，别为一批新笔记存 N 次） */
export async function addManualExclusions(paths: readonly string[]): Promise<void> {
  if (!paths.length) return;
  await commitAutoConfig((c) => addExclusionsToConfig(c, paths, 'manual'));
}

export async function clearOrphanExclusions(): Promise<void> {
  await commitAutoConfig((c) => clearOrphanExclusionsFromConfig(c));
  notice(t('settings.auto.exCleared'), 'success');
}

/** 真正入库后记一次；失败只吞掉（统计不该拦住复习本身） */
export async function recordAutoAdded(folderId: string, count: number): Promise<void> {
  if (!count) return;
  try {
    await commitAutoConfig((c) => recordFolderAdds(c, folderId, count));
  } catch (e) {
    console.error('[bz] 自动加入统计写入失败', e);
  }
}

/** 某目录当前生效的策略（目录详情里显示「跟随全局（先问我）」） */
export function effectivePolicyOf(folderId: string): AutoPolicy | null {
  const cfg = currentAutoConfig();
  const folder = cfg.folders.find((f) => f.id === folderId);
  return folder ? effectivePolicy(cfg, folder) : null;
}
