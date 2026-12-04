/* ============================================================
 * bz · Anki 文件导入（review/anki-import.ts，2026-11-20）
 *
 * 选文件 → 解析 → **补选媒体（可选）** → **预览确认** → 才写盘。
 *
 * 文件选择走 `<input type="file">`：桌面 Electron 下它是系统原生对话框，
 * 移动端是系统自带文件选择器，两端都能选 **vault 之外任意位置** 的导出文件；
 * 只用 File.text() / File.arrayBuffer() 读内容，不依赖磁盘路径 —— 导入的卡没有回链，
 * 本来就不需要位置，省掉 Electron dialog + fs 那套逐版本兜底。
 *
 * Anki「笔记纯文本」导出只带媒体**文件名**不带文件本身。这里在解析后询问用户
 * 要不要补选对应的图片/音频：按文件名配对、落进库内 anki-media 目录、撞名改名，
 * 再把卡片的 media / occlusion 指向真实文件。不补选就退回原来的占位文字，
 * 一条链路两种结果都摊在预览里给人看。
 *
 * 解析与配对是纯函数（anki-cards.ts / anki-media.ts，可单测）；这里只管选择、
 * 落盘、预览、提示。
 * ============================================================ */
import type { App } from 'obsidian';
import { notice } from '../core/notice';
import { uiModal } from '../core/ui/modal';
import { openFlowDialog } from '../core/flow-dialog';
import { markOwned } from '../core/scope';
import { esc } from './ui/html-bridge';
import { parseAnkiFile, type AnkiParseStats, type ParsedAnkiCard } from './anki-cards';
import { ankiMediaDir, isAudioName, isImageName, mediaBaseName, planAnkiMedia } from './anki-media';
import { startApkgImport } from './apkg-import-ui';
import { ANKI_ACCEPT, sniffAnkiPick } from './anki-file';
import type { ReviewDataManager } from './data';
import { locale, t } from '../i18n/strings';
import { listSep } from './add-flow-model';

/* 列表分隔符（顿号只用于中文；英文界面用逗号 + 空格）。C18：两个导入界面原来各写
   一份，现统一从 add-flow-model 引（那里是零依赖叶片，避免 anki-import ↔ apkg 成环）。 */

/* 补选的媒体文件后缀；image/* / audio/* 兜住移动端 MIME 上报 */
const MEDIA_ACCEPT =
  '.png,.jpg,.jpeg,.gif,.webp,.bmp,.svg,.mp3,.wav,.ogg,.m4a,.aac,.flac,.webm,image/*,audio/*';

/** 媒体落盘目录（vault 相对），跟数据目录一起走、跟着库走 */
export { ankiMediaDir } from './anki-media';

type PickedAnkiFile =
  | { kind: 'text'; name: string; raw: string }
  | { kind: 'package'; name: string; bytes: Uint8Array };

/** 文件框关闭后等 change 的宽限：macOS 上 focus 会先到，change 偶尔慢半拍。 */
const PICK_CANCEL_GRACE_MS = 2000;

/** 选一份 Anki 导出（文本或整包）：系统对话框；取消 / 读不到 → null */
function pickAnkiFile(): Promise<PickedAnkiFile | null> {
  return new Promise((resolve) => {
    const input = createEl('input');
    input.type = 'file';
    input.accept = ANKI_ACCEPT;
    input.hidden = true;
    markOwned(input);
    document.body.appendChild(input);

    let settled = false;
    let reading = false;
    let cancelTimer: number | null = null;
    const clearCancel = (): void => {
      if (cancelTimer !== null) {
        window.clearTimeout(cancelTimer);
        cancelTimer = null;
      }
    };
    const finish = (value: PickedAnkiFile | null): void => {
      if (settled) return;
      settled = true;
      clearCancel();
      window.removeEventListener('focus', onFocus);
      input.remove();
      resolve(value);
    };

    const readFile = (file: File): void => {
      if (settled || reading) return;
      reading = true;
      const name = file.name || t('anki.exportTitle');
      void file
        .arrayBuffer()
        .then((buf) => {
          const bytes = new Uint8Array(buf);
          const kind = sniffAnkiPick(name, bytes);
          if (kind === 'unsupported') {
            notice(t('anki.err.typeNamed', { name }), 'warning');
            finish(null);
            return;
          }
          if (kind === 'package') {
            finish({ kind: 'package', name, bytes });
            return;
          }
          finish({ kind: 'text', name, raw: new TextDecoder().decode(bytes) });
        })
        .catch(() => {
          notice(t('anki.readFailed'), 'warning');
          finish(null);
        });
    };

    const takePicked = (): void => {
      const file = input.files?.[0];
      if (file) readFile(file);
      else finish(null);
    };

    /* 取消检测：对话框关闭后窗口回焦。macOS 的 change 可能晚于 focus，
       所以宽限内先看 files；真有文件就直接读，不把「慢半拍」误判成取消。 */
    const onFocus = (): void => {
      clearCancel();
      cancelTimer = window.setTimeout(() => {
        cancelTimer = null;
        if (!settled) takePicked();
      }, PICK_CANCEL_GRACE_MS);
    };

    input.addEventListener('change', takePicked);
    /* 新 Chromium 的显式取消事件：用户点「取消」时不用等宽限。 */
    input.addEventListener('cancel', () => finish(null));
    window.addEventListener('focus', onFocus);
    /* 必须在点击的同步栈里触发，异步弹会被浏览器拦成「非用户手势」 */
    input.click();
  });
}

/** 多选补选的媒体文件（系统对话框）：取消 → 空数组 */
function pickAnkiMediaFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = createEl('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = MEDIA_ACCEPT;
    input.hidden = true;
    markOwned(input);
    document.body.appendChild(input);

    let settled = false;
    let cancelTimer: number | null = null;
    const clearCancel = (): void => {
      if (cancelTimer !== null) {
        window.clearTimeout(cancelTimer);
        cancelTimer = null;
      }
    };
    const finish = (files: File[]): void => {
      if (settled) return;
      settled = true;
      clearCancel();
      window.removeEventListener('focus', onFocus);
      input.remove();
      resolve(files);
    };
    const takePicked = (): void => {
      const files = Array.from(input.files ?? []);
      finish(files);
    };
    const onFocus = (): void => {
      clearCancel();
      cancelTimer = window.setTimeout(() => {
        cancelTimer = null;
        if (!settled) takePicked();
      }, PICK_CANCEL_GRACE_MS);
    };

    input.addEventListener('change', takePicked);
    input.addEventListener('cancel', () => finish([]));
    window.addEventListener('focus', onFocus);
    input.click();
  });
}

/** 跳过原因的一行摘要（预览列表与「没认出卡」提示共用） */
function skipParts(stats: AnkiParseStats): string[] {
  const s = stats.skipped;
  const out: string[] = [];
  if (s.empty) out.push(t('anki.skip.empty', { n: s.empty }));
  if (s.short) out.push(t('anki.skip.short', { n: s.short }));
  if (s.emptyFront) out.push(t('anki.skip.emptyFront', { n: s.emptyFront }));
  if (s.emptyBack) out.push(t('anki.skip.emptyBack', { n: s.emptyBack }));
  if (s.noCloze) out.push(t('anki.skip.noCloze', { n: s.noCloze }));
  return out;
}

/** 汇总解析出的卡片引用了哪些媒体文件名（去重） */
function collectRefs(cards: ParsedAnkiCard[]): string[] {
  const out: string[] = [];
  for (const c of cards) {
    for (const r of c.mediaRefs ?? []) {
      const name = mediaBaseName(r);
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

/** 库内已有文件路径（撞名避让用）；目录不存在返回空 */
async function occupiedPaths(app: App, dir: string): Promise<string[]> {
  try {
    const listed = (await app.vault.adapter.list(dir)) as { files?: string[] };
    return listed?.files ?? [];
  } catch {
    return [];
  }
}

/**
 * 补选媒体 → 配对 → 落盘 → 改写卡片，返回给人看的统计（直接并进 stats）。
 * 用户跳过 / 没选到文件：一律不改写，卡片保留占位文字。
 */
async function attachMedia(app: App, cards: ParsedAnkiCard[], stats: AnkiParseStats): Promise<void> {
  const refs = collectRefs(cards);
  if (!refs.length) return;

  const names = refs.slice(0, 4).join(listSep()) + (refs.length > 4 ? t('anki.andMore', { n: refs.length }) : '');
  const choice = await openFlowDialog({
    title: t('anki.mediaTitle'),
    message:
      t('anki.mediaIntro', { n: refs.length, names }) +
      t('anki.mediaDesc'),
    actions: [
      { label: t('anki.skipMedia'), value: 'skip' },
      { label: t('anki.chooseMedia'), value: 'pick', cta: true },
    ],
  });
  if (choice !== 'pick') {
    stats.mediaMissing = refs.length;
    return;
  }

  const files = await pickAnkiMediaFiles();
  if (!files.length) {
    stats.mediaMissing = refs.length;
    return;
  }

  const dir = ankiMediaDir();
  const plan = planAnkiMedia({
    refs,
    selectedNames: files.map((f) => f.name || 'media'),
    occupied: await occupiedPaths(app, dir),
    dir,
  });
  stats.renamed = plan.renamed;

  /* 落盘：先建目录，再按计划写；单个写失败不阻断其余，也不改卡片指向 */
  try {
    if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
  } catch {
    /* 已存在 / 并发创建：后面的 writeBinary 会给出真实错误 */
  }
  const written = new Set<string>();
  for (const w of plan.writes) {
    const file = files[w.index];
    if (!file) continue;
    try {
      await app.vault.adapter.writeBinary(w.target, await file.arrayBuffer());
      written.add(w.target);
    } catch {
      /* 写不进的这张不参与配对，下面的 matched 里会剔除 */
    }
  }

  stats.mediaMatched = 0;
  stats.mediaMissing = 0;
  /* 按引用名把卡片的媒体字段指向真实库内路径；遮挡卡的图也在这里落位 */
  for (const c of cards) {
    if (!c.mediaRefs?.length) continue;
    const images: string[] = [];
    let audio: string | undefined;
    for (const ref of c.mediaRefs) {
      const target = plan.matched.get(mediaBaseName(ref));
      if (!target || !written.has(target)) {
        stats.mediaMissing += 1;
        continue;
      }
      /* C17：计划层已按扩展名过滤；这里再守一道，类型对不上的文件绝不配给卡片 */
      const wantAudio = isAudioName(ref);
      const wantImage = isImageName(ref);
      if ((wantAudio && !isAudioName(target)) || (wantImage && !isImageName(target))) {
        stats.mediaMissing += 1;
        continue;
      }
      stats.mediaMatched += 1;
      if (wantAudio) audio = target;
      else if (wantImage) images.push(target);
    }
    if (c.card.mode === 'occlusion' && c.card.occlusion) {
      const first = images[0] ?? '';
      c.card.occlusion = { image: first, regions: c.card.occlusion.regions };
    } else if (images.length || audio) {
      c.card.media = {
        images: images.length ? images : c.card.media?.images,
        audio: audio ?? c.card.media?.audio,
      };
      /* 配上媒体就转成媒体卡，复习时图能显示、音频能播；文字仍在 text 里 */
      if (c.card.mode === 'flashcard' || c.card.mode === 'cloze') c.card.mode = 'media';
    }
  }
}

/** 预览弹窗内容：进多少 / 跳过什么 / 媒体配对结果 / 格式边界，摊开给人看 */
function previewHtml(name: string, stats: AnkiParseStats): string {
  const skips = skipParts(stats);
  const lines: string[] = [];
  if (skips.length) lines.push(t('anki.listSkipped', { list: skips.join(listSep()) }));
  if (stats.mediaNames || stats.mediaMatched || stats.mediaMissing) {
    lines.push(
      t('anki.listMedia', {
        n: stats.media,
        files: stats.mediaNames,
        matched: stats.mediaMatched,
        missing: stats.mediaMissing,
      }),
    );
  }
  if (stats.occlusion) {
    lines.push(t('anki.listOcclusion', { n: stats.occlusion }));
  }
  if (stats.renamed) lines.push(t('anki.listRenamed', { n: stats.renamed }));
  if (stats.tagged) lines.push(t('anki.listTags', { n: stats.tagged }));

  return `
    <div class="bzrv-anki-preview">
      <p class="bzrv-anki-file">${esc(t('anki.fileLine', { name }))}</p>
      <div class="bzrv-anki-nums">
        <span>${t('anki.previewCount', { n: stats.cards })}</span>
        <span>${t('apkg.typeQa')} <b>${stats.qa}</b></span>
        <span>${t('apkg.typeCloze')} <b>${stats.cloze}</b></span>
        ${stats.occlusion ? t('anki.statOcclusion', { n: stats.occlusion }) : ''}
        ${stats.reversed ? t('anki.statReversed', { n: stats.reversed }) : ''}
        ${stats.multiCloze ? t('anki.statMultiCloze', { n: stats.multiCloze }) : ''}
      </div>
      ${lines.length ? `<ul class="bzrv-anki-list">${lines.join('')}</ul>` : ''}
      <p class="bzrv-anki-note">${t('anki.previewNote')}</p>
      ${stats.mediaMissing ? t('anki.warnMissing') : ''}
      <div class="bzrv-btn-row bzrv-anki-acts">
        <button type="button" class="bzrv-btn bzrv-btn--ghost" data-act="anki-cancel">${t('common.cancel')}</button>
        <button type="button" class="bzrv-btn bzrv-btn--primary" data-act="anki-confirm">${t('anki.confirm', { n: stats.cards })}</button>
      </div>
    </div>`;
}

/** 写盘 + 结果明细（用户确认后才走到这里） */
async function commitAnkiCards(cards: ParsedAnkiCard[], dm: ReviewDataManager): Promise<void> {
  /* 直接取 addCards 的 keys：它才知道哪些卡因去重/额度被跳过。分项只数真正
     新增的卡，开头 added 与括号里的问答/挖空才对得上；媒体/遮挡卡同样按 key 计入。 */
  const res = await dm.addCards(cards.map((c) => c.card));
  const addedKeys = new Set(res.keys);
  const addedCards = cards.filter((c) => addedKeys.has(c.card.key));
  const qa = addedCards.filter((c) => c.syntax === 'qa').length;
  const cloze = addedCards.filter((c) => c.syntax === 'cloze').length;
  /* C3：整批放行但越过基础版上限时，addCards 把提醒放在 overLimitMessage 里——
     原来只读 rejected，这句「这次全进了、下次要先升级」会丢。 */
  const overTail = res.overLimitMessage ? `${locale() === 'zh' ? '。' : '. '}${res.overLimitMessage}` : '';
  notice(
    t('anki.doneTitle', { n: res.added, qa, cloze }) +
      (res.skipped ? t('anki.doneSkipped', { n: res.skipped }) : '') +
      (res.rejected ? t('anki.doneOverLimit', { n: res.rejected }) : '') +
      overTail,
    res.added ? 'success' : 'warning',
  );
  const { reviewApp } = await import('./app');
  void reviewApp.refreshPanel();
}

/**
 * 打开系统文件选择框导入；设置页按钮、空态按钮、命令面板都走这里。
 * 选完先解析，有媒体引用就问要不要补选，最后弹预览，用户点「确认导入」才写盘。
 */
export async function importAnkiFromPicker(app: App, dm: ReviewDataManager): Promise<void> {
  const picked = await pickAnkiFile();
  if (!picked) return;

  if (picked.kind === 'package') {
    await startApkgImport(app, dm, { name: picked.name, bytes: picked.bytes });
    return;
  }

  const { cards, stats } = parseAnkiFile(picked.raw, picked.name);
  if (!cards.length) {
    const why = skipParts(stats).join('、');
    notice(why ? t('anki.nothingWhy', { why }) : t('anki.nothing'), 'warning');
    return;
  }

  /* 有媒体引用就先问要不要补选文件，配对落盘后才进预览 */
  if (stats.mediaNames) await attachMedia(app, cards, stats);

  const modal = uiModal({
    content: previewHtml(picked.name, stats),
    title: t('anki.title'),
    head: true,
    className: 'bzrv-anki-modal',
  });
  modal.popup.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'anki-cancel') {
      modal.close();
    } else if (act === 'anki-confirm') {
      modal.close();
      void commitAnkiCards(cards, dm);
    }
  });
}

/**
 * 兼容旧调用（命令面板曾经从「当前激活文件」导）：现在一律走系统选择框，
 * 不再要求文件在库内、也不再依赖活动文件。
 */
export async function importAnkiFromActiveFile(app: App, dm: ReviewDataManager): Promise<void> {
  await importAnkiFromPicker(app, dm);
}
