/* ============================================================
 * bz · Anki 整包导入界面（review/apkg-import-ui.ts，2026-12-02）
 *
 * 两屏：设置（选牌组 / 遮罩 / 进度 / 归属）→ 预览（把差异摊开）→ 写盘。
 * 解析、遮罩、排期都在 apkg-model.ts；这里只管把选择收上来、
 * 把媒体落进 anki-media、把卡交给 addCards。
 *
 * 和「笔记纯文本」导入共用入口：那边只有文本，这边是整包，媒体随包带。
 * ============================================================ */
import type { App } from 'obsidian';
import { notice } from '../core/notice';
import { uiModal } from '../core/ui/modal';
import { AutoList } from '../core/ui/autolist';
import { ANKI_DECK_BATCH } from './list-window';
import { esc } from './ui/html-bridge';
import { isPaid, batchQuota } from '../data/entitlement';
import { t } from '../i18n/strings';
import {
  attachApkgMedia,
  buildApkgCards,
  computeApkgStats,
  loadApkgMasks,
  readApkgCollection,
  type ApkgCollection,
  type ApkgStats,
  type ParsedApkgCard,
} from './apkg-model';
import { ApkgError, readApkgMedia, readApkgPackage, type ApkgPackage } from './apkg-package';
import { ankiMediaDir, chooseApkgMediaTarget } from './anki-media';
import { planCounts, type ReviewDataManager } from './data';

/** 受控 HTML 装载：DOMParser 解析后导入节点，不直接写 innerHTML/outerHTML/insertAdjacentHTML。 */
function appendMarkup(el: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  el.append(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
}

function setInnerMarkup(el: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  el.replaceChildren(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
}

export interface PickedApkg {
  name: string;
  bytes: Uint8Array;
}

interface SetupState {
  app: App;
  dm: ReviewDataManager;
  pkg: ApkgPackage;
  col: ApkgCollection;
  name: string;
  selected: Set<number>;
  keepMasks: boolean;
  keepProgress: boolean;
  placement: 'original' | 'merge';
  mergeName: string;
}

const MAX_DECK_NAMES = 3;

import { listSep } from './add-flow-model';

function deckNames(col: ApkgCollection): string {
  const names = col.decks.slice(0, MAX_DECK_NAMES).map((d) => d.name);
  const rest = col.decks.length - names.length;
  /* C18：说「等剩余 N 个」而不是总数——列 3 个名字却说「等 8 个」会让人以为还有 8 个没列 */
  return names.join(listSep()) + (rest > 0 ? t('apkg.deckMore', { n: rest }) : '');
}

function selectedCollection(state: SetupState): ApkgCollection {
  const notes = state.col.notes.filter((n) => state.selected.has(n.deckId));
  const cids = new Set(notes.flatMap((n) => n.cards.map((c) => c.cid)));
  const decks = state.col.decks.filter((d) => state.selected.has(d.id));
  const revlog = state.col.revlog.filter((r) => cids.has(r.cid));
  const col: ApkgCollection = { ...state.col, notes, decks, revlog, stats: state.col.stats };
  col.stats = computeApkgStats(col);
  return col;
}

function effective(state: SetupState, stats: ApkgStats): { masks: boolean; progress: boolean } {
  return {
    masks: state.keepMasks && stats.maskImages > 0,
    progress: state.keepProgress && (stats.scheduledCards > 0 || stats.history > 0),
  };
}

function cardsFor(state: SetupState, col: ApkgCollection, stats: ApkgStats): ParsedApkgCard[] {
  const flags = effective(state, stats);
  return buildApkgCards(col, { keepMasks: flags.masks, keepProgress: flags.progress });
}

const APKG_ICON = {
  mask: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"><rect x="2.1" y="3.1" width="8.3" height="8.3" rx="1.6"/><rect x="5.6" y="5.8" width="8.3" height="8.3" rx="1.6"/></svg>`,
  progress: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 6.2A5.6 5.6 0 1 0 13 10"/><path d="M13.2 2.9v3.4h-3.4"/><path d="M8 5.3v3.1l2.1 1.2"/></svg>`,
  place: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2.3 4.1h4l1.2 1.4h6.2v6.3H2.3z"/><path d="M2.3 7.1h11.4"/></svg>`,
};

interface SegItem {
  value: string;
  label: string;
  on: boolean;
}

function settingSeg(act: string, aria: string, items: SegItem[]): string {
  return `<div class="bzrv-apkg-setseg" role="group"><span class="bzrv-sr-only">${esc(aria)}</span>${items
    .map(
      (item) =>
        `<button type="button" class="${item.on ? 'is-on' : ''}" data-act="${act}" data-value="${item.value}" aria-pressed="${item.on}">${esc(item.label)}</button>`,
    )
    .join('')}</div>`;
}

function settingCard(opts: {
  key: 'mask' | 'progress' | 'place';
  icon: string;
  label: string;
  body: string;
  hint: string;
  hintAttr?: string;
  /** 这一项当前是否可用（无遮罩图 / 无进度时显示「无」占位）；勾选牌组后可能变化 */
  ready?: boolean;
}): string {
  return `
    <div class="bzrv-apkg-setting" data-setting="${opts.key}" data-ready="${opts.ready === false ? '0' : '1'}">
      <span class="bzrv-apkg-setting-icon" aria-hidden="true">${opts.icon}</span>
      <div class="bzrv-apkg-setting-body">
        <div class="bzrv-apkg-setting-top">
          <span class="bzrv-apkg-setting-label">${esc(opts.label)}</span>
          ${opts.body}
        </div>
        <div class="bzrv-apkg-setting-hint"${opts.hintAttr ?? ''}>${opts.hint}</div>
      </div>
    </div>`;
}

/** 遮罩卡（可用性随选中牌组变化，C4：refreshOptions 会整卡重建） */
function maskSettingCard(state: SetupState, stats: ApkgStats): string {
  const flags = effective(state, stats);
  const ready = stats.maskImages > 0;
  return settingCard({
    key: 'mask',
    icon: APKG_ICON.mask,
    label: t('apkg.labelMask'),
    body: ready
      ? settingSeg('apkg-mask', t('apkg.maskTitle'), [
          { value: 'keep', label: t('apkg.maskKeepShort'), on: flags.masks },
          { value: 'drop', label: t('apkg.maskDropShort'), on: !flags.masks },
        ])
      : `<span class="bzrv-apkg-setting-value is-muted">${esc(t('apkg.maskNone'))}</span>`,
    hint: esc(maskHint(stats, flags.masks)),
    hintAttr: ' data-apkg-mask-hint',
    ready,
  });
}

/** 进度卡（可用性随选中牌组变化，C4：refreshOptions 会整卡重建） */
function progressSettingCard(state: SetupState, stats: ApkgStats): string {
  const flags = effective(state, stats);
  const ready = stats.scheduledCards > 0 || stats.history > 0;
  return settingCard({
    key: 'progress',
    icon: APKG_ICON.progress,
    label: t('apkg.labelProgress'),
    body: ready
      ? settingSeg('apkg-progress', t('apkg.progressTitle'), [
          { value: 'keep', label: t('apkg.progressKeep'), on: flags.progress },
          { value: 'drop', label: t('apkg.progressDropShort'), on: !flags.progress },
        ])
      : `<span class="bzrv-apkg-setting-value is-muted">${esc(t('apkg.progressNone'))}</span>`,
    hint: esc(ready ? progressHint(stats, flags.progress) : t('apkg.progressNoneHint')),
    hintAttr: ' data-apkg-progress-hint',
    ready,
  });
}

/** 归属卡（只跟用户选择有关，不随牌组勾选变化） */
function placeSettingCard(state: SetupState): string {
  return settingCard({
    key: 'place',
    icon: APKG_ICON.place,
    label: t('apkg.labelPlace'),
    body: settingSeg('apkg-place', t('apkg.placement'), [
      { value: 'original', label: t('apkg.placeOriginalShort'), on: state.placement === 'original' },
      { value: 'merge', label: t('apkg.placeMergeShort'), on: state.placement === 'merge' },
    ]),
    hint: placementExtraHtml(state),
    hintAttr: ' data-place-extra',
    ready: true,
  });
}

function progressHint(stats: ApkgStats, keep: boolean): string {
  if (!keep) return t('apkg.progressDropHint');
  const parts: string[] = [];
  if (stats.scheduledCards) parts.push(t('apkg.progressHintScheduled', { n: stats.scheduledCards }));
  if (stats.overdue) parts.push(t('apkg.progressHintOverdue', { n: stats.overdue }));
  return parts.length ? parts.join(' · ') : t('apkg.progressHistoryHint', { n: stats.history });
}

function maskHint(stats: ApkgStats, keep: boolean): string {
  return keep ? t('apkg.maskHint', { n: stats.maskRegions }) : t('apkg.maskDropHint');
}

type ApkgDeck = ApkgCollection['decks'][number];

/** 牌组行：首屏与滚到底续画共用这一份。 */
export function deckRowsHtml(decks: readonly ApkgDeck[], selected: ReadonlySet<number>): string {
  return decks
    .map((d) => {
      const on = selected.has(d.id);
      return `
        <label class="bzrv-apkg-deck">
          <input type="checkbox" data-act="apkg-deck" data-id="${d.id}" ${on ? 'checked' : ''}>
          <span class="bzrv-apkg-deck-name">${esc(d.name)}</span>
          <span class="bzrv-apkg-deck-count">${t('apkg.deckCount', { n: d.count })}</span>
        </label>`;
    })
    .join('');
}

function placementExtraHtml(state: SetupState): string {
  return state.placement === 'merge'
    ? `<label class="bzrv-apkg-mergefield"><span class="bzrv-sr-only">${esc(t('apkg.mergeName'))}</span><input type="text" class="bzrv-apkg-mergeinput" data-act="apkg-merge" value="${esc(state.mergeName)}" placeholder="${esc(t('apkg.mergePlaceholderShort'))}"></label>`
    : `<span>${esc(t('apkg.placeHint'))}</span>`;
}

/**
 * 设置屏「预览 N 张」的 N：O(notes) 轻量估算。
 *
 * C18：页面渲染/勾选牌组时不调用 buildApkgCards（97 牌组 / 上千卡全量建卡会明显卡顿），
 * 只按「每条笔记的卡槽数」累加（Anki 一条笔记可拆多张卡；没有卡槽时按 1 张算——
 * buildApkgCards 也会给它兜底造一张）。所以这是**估算**：空笔记 / 无内容笔记在
 * 真正构建时会被丢掉，按钮上只显示「可导入张数（约）」，准确张数以预览屏为准。
 * 若估算 > 0 而构建结果确实 0 张，next() 会先拦下并提示，不会出现「能点但预览 0 张」。
 */
function estimatedCardCount(state: SetupState): number {
  let n = 0;
  for (const note of state.col.notes) {
    if (!state.selected.has(note.deckId)) continue;
    n += Math.max(1, note.cards.length);
  }
  return n;
}

function setupHtml(state: SetupState): string {
  const col = selectedCollection(state);
  const stats = col.stats;
  const allOn = state.selected.size === state.col.decks.length;
  /* C18：卡数走上面的轻量估算，不在设置屏构建整批卡片（准确张数留给预览屏）。 */
  const cardCount = estimatedCardCount(state);

  const firstDecks = state.col.decks.slice(0, ANKI_DECK_BATCH);
  const deckRows = deckRowsHtml(firstDecks, state.selected);
  const deckMore =
    state.col.decks.length > firstDecks.length ? `<div class="bzrv-auto-sentinel" data-deck-sentinel></div>` : '';

  const maskCard = maskSettingCard(state, stats);
  const progressCard = progressSettingCard(state, stats);
  const placeCard = placeSettingCard(state);

  return `
    <div class="bzrv-apkg bzrv-apkg--setup">
      <div class="bzrv-apkg-body">
      <div class="bzrv-apkg-head">
        <span class="bzrv-apkg-tag">APKG</span>
        <div class="bzrv-apkg-head-text">
          <p class="bzrv-apkg-name">${esc(state.name)}</p>
          <p class="bzrv-apkg-meta">${t('apkg.fileMeta', {
            decks: state.col.decks.length,
            notes: state.col.notes.length,
            cards: state.col.stats.cards,
          })}</p>
        </div>
        <div class="bzrv-apkg-quick">
          <span class="bzrv-apkg-stat"><b>${state.pkg.media.size}</b>${t('apkg.statMedia')}</span>
          <span class="bzrv-apkg-stat"><b>${stats.history}</b>${t('apkg.statHistory')}</span>
        </div>
      </div>

      <section class="bzrv-apkg-sec bzrv-apkg-deck-section">
        <div class="bzrv-apkg-sec-head bzrv-apkg-sec-head--row">
          <div class="bzrv-apkg-deck-title">
            <span class="bzrv-apkg-sec-title">${t('apkg.pickDecks')}</span>
            <span class="bzrv-apkg-selected" data-apkg-selected>${t('apkg.selectedCount', {
              n: state.selected.size,
              total: state.col.decks.length,
            })}</span>
          </div>
          <button type="button" class="bzrv-apkg-link" data-act="apkg-all" data-apkg-all>${allOn ? t('apkg.noneDecks') : t('apkg.allDecks')}</button>
        </div>
        <div class="bzrv-apkg-deck-scroll">
          <div class="bzrv-apkg-decks" data-deck-host>${deckRows}</div>
          ${deckMore}
        </div>
      </section>

      <section class="bzrv-apkg-settings">
        <span class="bzrv-sr-only">${esc(t('apkg.settings'))}</span>
        ${maskCard}
        ${progressCard}
        ${placeCard}
      </section>
      </div>

      <div class="bzrv-apkg-actions">
        <button type="button" class="bzrv-btn bzrv-btn--ghost" data-act="apkg-cancel">${t('apkg.cancel')}</button>
        <button type="button" class="bzrv-btn bzrv-btn--primary" data-act="apkg-next" data-apkg-next ${cardCount ? '' : 'disabled'}>${cardCount ? t('apkg.next', { n: cardCount }) : t('apkg.nextShort')}</button>
      </div>
    </div>`;
}

function mediaLine(stats: ApkgStats, flags: { masks: boolean }): string {
  const audio = stats.audios ? t('apkg.audioPart', { n: stats.audios }) : '';
  let svg = '';
  if (!flags.masks) {
    if (stats.emptySvg) svg = t('apkg.svgEmpty', { n: stats.emptySvg });
    else if (stats.svgs) svg = t('apkg.svgDropped', { n: stats.svgs });
  } else if (stats.svgs) {
    svg = t('apkg.svgKept', { n: stats.svgs });
  }
  return t('apkg.previewMediaLine', {
    images: stats.images,
    refs: stats.refs,
    audio,
    svg,
  });
}

function typeChips(cards: ParsedApkgCard[]): string {
  const counts = {
    qa: 0,
    cloze: 0,
    occlusion: 0,
    media: 0,
    image: 0,
  };
  for (const c of cards) {
    if (c.syntax === 'occlusion') counts.occlusion += 1;
    else if (c.syntax === 'cloze') counts.cloze += 1;
    else if (c.syntax === 'qa') counts.qa += 1;
    else if (c.card.text.trim()) counts.media += 1;
    else counts.image += 1;
  }
  const rows: Array<[string, number]> = [
    [t('apkg.typeQa'), counts.qa],
    [t('apkg.typeCloze'), counts.cloze],
    [t('apkg.typeOcclusion'), counts.occlusion],
    [t('apkg.typeMedia'), counts.media],
    [t('apkg.typeImage'), counts.image],
  ];
  return rows
    .filter(([, n]) => n > 0)
    .map(([label, n]) => `<span class="bzrv-apkg-chip">${esc(label)} <b>${n}</b></span>`)
    .join('');
}

/**
 * 预览屏。
 *
 * `overLimit`：导入后合计越过基础版上限（C13）——按「已有条目 + 本批」判断，
 * 而不是只看本批 > 50（已有 40 条再导 20 张也会超）。由调用方异步读盘后传入。
 */
function previewHtml(
  state: SetupState,
  col: ApkgCollection,
  cards: ParsedApkgCard[],
  overLimit: boolean,
): string {
  const stats = col.stats;
  const flags = effective(state, stats);
  const warnings: string[] = [];
  const srcCards = stats.cards;
  if (cards.length !== srcCards) warnings.push(t('apkg.warnExtraCards', { src: srcCards, out: cards.length }));
  if (!isPaid() && overLimit) warnings.push(t('apkg.warnQuota', { n: cards.length }));

  const deck =
    state.placement === 'merge'
      ? t('apkg.previewDeckMerge', { name: state.mergeName.trim() || t('apkg.mergePlaceholder') })
      : t('apkg.previewDeckOriginal', { names: deckNames(col) });

  return `
    <div class="bzrv-apkg bzrv-apkg--preview">
      <div class="bzrv-apkg-body">
      <div class="bzrv-apkg-head">
        <span class="bzrv-apkg-tag">APKG</span>
        <div class="bzrv-apkg-head-text">
          <p class="bzrv-apkg-name">${esc(state.name)}</p>
          <p class="bzrv-apkg-meta">${t('apkg.previewSummary', { notes: stats.notes, cards: cards.length })}</p>
        </div>
      </div>

      <div class="bzrv-apkg-chips">${typeChips(cards)}</div>

      <div class="bzrv-apkg-rows">
        <div class="bzrv-apkg-row"><span>${t('apkg.previewDeck')}</span><b>${esc(deck)}</b></div>
        <div class="bzrv-apkg-row"><span>${t('apkg.previewMedia')}</span><b>${esc(mediaLine(stats, flags))}</b></div>
        <div class="bzrv-apkg-row"><span>${t('apkg.previewMask')}</span><b>${
          flags.masks
            ? esc(t('apkg.previewMaskKeep', { regions: stats.maskRegions, cards: cards.filter((c) => c.syntax === 'occlusion').length }))
            : esc(t('apkg.previewMaskDrop'))
        }</b></div>
        <div class="bzrv-apkg-row"><span>${t('apkg.previewProgress')}</span><b>${
          flags.progress
            ? esc(t('apkg.previewProgressKeep', { n: stats.scheduledCards, history: stats.history }))
            : esc(t('apkg.previewProgressDrop'))
        }</b></div>
      </div>

      ${warnings.map((w) => `<p class="bzrv-apkg-warn">${esc(w)}</p>`).join('')}
      ${
        flags.masks && stats.approxRegions
          ? `<p class="bzrv-apkg-note">${esc(t('apkg.maskApprox', { n: stats.approxRegions }))}</p>`
          : ''
      }
      </div>

      <div class="bzrv-apkg-actions">
        <button type="button" class="bzrv-btn bzrv-btn--ghost" data-act="apkg-back">${t('apkg.previewAgain')}</button>
        <button type="button" class="bzrv-btn bzrv-btn--primary" data-act="apkg-confirm">${t('apkg.confirm', { n: cards.length })}</button>
      </div>
    </div>`;
}

async function occupiedPaths(app: App, dir: string): Promise<string[]> {
  try {
    const listed = (await app.vault.adapter.list(dir)) as { files?: string[] };
    return listed?.files ?? [];
  } catch {
    return [];
  }
}

async function existingBytes(app: App, path: string): Promise<Uint8Array | null> {
  try {
    const buf = await app.vault.adapter.readBinary(path);
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

/** 把包里的媒体按卡片实际引用落盘；返回引用名 → 库内路径。 */
async function writePackageMedia(
  app: App,
  pkg: ApkgPackage,
  cards: ParsedApkgCard[],
): Promise<{ written: Map<string, string>; failed: number }> {
  const refs: string[] = [];
  for (const c of cards) {
    for (const r of c.mediaRefs) {
      if (pkg.media.has(r) && !refs.includes(r)) refs.push(r);
    }
  }
  const written = new Map<string, string>();
  if (!refs.length) return { written, failed: 0 };

  const dir = ankiMediaDir();
  const occupied = await occupiedPaths(app, dir);
  const exists = new Set(occupied.map((p) => p.toLowerCase()));
  const taken = new Set(exists);
  try {
    if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
  } catch {
    /* 已存在 / 并发创建：writeBinary 会给真实错误 */
  }

  let failed = 0;
  for (const ref of refs) {
    const bytes = await readApkgMedia(pkg, ref);
    if (!bytes) {
      failed += 1;
      continue;
    }
    const { target, reuse } = await chooseApkgMediaTarget({
      ref,
      bytes,
      dir,
      taken,
      exists,
      readExisting: (path) => existingBytes(app, path),
    });
    if (reuse) {
      written.set(ref, target);
      continue;
    }
    try {
      await app.vault.adapter.writeBinary(target, bytes.slice().buffer);
      written.set(ref, target);
      taken.add(target.toLowerCase());
    } catch {
      failed += 1;
    }
  }
  return { written, failed };
}

async function commitApkg(state: SetupState, col: ApkgCollection, cards: ParsedApkgCard[]): Promise<{
  added: number;
  skipped: number;
  rejected: number;
  mediaMatched: number;
  mediaMissing: number;
  mediaFailed: number;
  overLimitMessage: string;
}> {
  const media = await writePackageMedia(state.app, state.pkg, cards);
  attachApkgMedia(cards, media.written);
  const refs = new Set(cards.flatMap((c) => c.mediaRefs));
  const mediaMissing = [...refs].filter((r) => !media.written.has(r)).length;
  const schedules = new Map(
    cards.filter((c) => c.schedule).map((c) => [c.card.key, c.schedule!] as const),
  );
  const deck = state.placement === 'merge' ? state.mergeName.trim() : undefined;
  const res = await state.dm.addCards(cards.map((c) => c.card), schedules, deck);
  return {
    added: res.added,
    skipped: res.skipped,
    rejected: res.rejected,
    mediaMatched: media.written.size,
    mediaMissing,
    mediaFailed: media.failed,
    overLimitMessage: res.overLimitMessage,
  };
}

function openDone(res: Awaited<ReturnType<typeof commitApkg>>): void {
  const body = `
    <div class="bzrv-apkg bzrv-apkg--done">
      <p class="bzrv-apkg-done-body">${esc(
        t('apkg.doneBody', {
          added: res.added,
          skipped: res.skipped ? t('apkg.doneSkipped', { n: res.skipped }) : '',
          rejected: res.rejected ? t('apkg.doneRejected', { n: res.rejected }) : '',
        }),
      )}</p>
      ${
        res.mediaMatched || res.mediaMissing
          ? `<p class="bzrv-apkg-note">${esc(t('apkg.doneMedia', { matched: res.mediaMatched, missing: res.mediaMissing }))}</p>`
          : ''
      }
      ${res.overLimitMessage ? `<p class="bzrv-apkg-warn">${esc(res.overLimitMessage)}</p>` : ''}
      ${res.mediaFailed ? `<p class="bzrv-apkg-warn">${esc(t('apkg.mediaWriteFailed', { n: res.mediaFailed }))}</p>` : ''}
      <div class="bzrv-apkg-actions">
        <button type="button" class="bzrv-btn bzrv-btn--primary" data-act="apkg-done">${t('apkg.doneClose')}</button>
      </div>
    </div>`;
  const modal = uiModal({ content: body, title: t('apkg.doneTitle'), head: true, size: 'lg', className: 'bzrv-apkg-modal' });
  modal.popup.addEventListener('click', (e) => {
    if ((e.target as HTMLElement | null)?.closest('[data-act="apkg-done"]')) modal.close();
  });
  void import('./app').then(({ reviewApp }) => reviewApp.refreshPanel());
}

async function openPreview(state: SetupState): Promise<void> {
  const col = selectedCollection(state);
  const stats = col.stats;
  const cards = cardsFor(state, col, stats);
  /* C13：配额按「已有条目 + 本批」判断（导入后合计），不是只看本批 > 50 */
  let overLimit = false;
  if (!isPaid() && cards.length) {
    try {
      const items = await state.dm.loadItems();
      overLimit = batchQuota(planCounts(items), cards.length).overLimit;
    } catch {
      overLimit = cards.length > 50; // 读盘失败退回旧口径，不挡导入
    }
  }
  const modal = uiModal({
    content: previewHtml(state, col, cards, overLimit),
    title: t('apkg.previewTitle'),
    head: true,
    size: 'lg',
    className: 'bzrv-apkg-modal bzrv-apkg-modal--preview',
  });
  let busy = false;
  modal.popup.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'apkg-back') {
      modal.close();
      openSetup(state);
    } else if (act === 'apkg-confirm' && !busy) {
      busy = true;
      const btn = modal.popup.querySelector<HTMLButtonElement>('[data-act="apkg-confirm"]');
      if (btn) {
        btn.disabled = true;
        btn.textContent = t('apkg.importing');
      }
      void commitApkg(state, col, cards)
        .then((res) => {
          modal.close();
          openDone(res);
        })
        .catch((err: unknown) => {
          busy = false;
          if (btn) {
            btn.disabled = false;
            btn.textContent = t('apkg.confirm', { n: cards.length });
          }
          notice(err instanceof Error ? err.message : String(err), 'warning');
        });
    }
  });
}

/** 设置屏：固定底栏与设置卡，只让牌组列表滚动；改选项不重建牌组节点。 */
export function openSetup(state: SetupState): void {
  let auto: { destroy: () => void } | null = null;
  const modal = uiModal({
    content: setupHtml(state),
    title: t('apkg.title'),
    head: true,
    size: 'lg',
    className: 'bzrv-apkg-modal bzrv-apkg-modal--setup',
    onClose: () => {
      auto?.destroy();
      auto = null;
    },
  });
  const root = modal.popup.querySelector<HTMLElement>('.bzrv-apkg');
  if (!root) return;

  const attachAuto = (): void => {
    const host = root.querySelector<HTMLElement>('[data-deck-host]');
    const sentinel = root.querySelector<HTMLElement>('[data-deck-sentinel]');
    if (!host || !sentinel) return;
    auto = new AutoList({
      host,
      sentinel,
      items: state.col.decks,
      start: ANKI_DECK_BATCH,
      batch: ANKI_DECK_BATCH,
      render: (slice) => {
        appendMarkup(host, deckRowsHtml(slice, state.selected));
      },
    });
  };

  const setSeg = (act: 'apkg-mask' | 'apkg-progress' | 'apkg-place', value: string): void => {
    root.querySelectorAll<HTMLElement>(`[data-act="${act}"]`).forEach((btn) => {
      const on = btn.dataset.value === value;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  };

  /** 设置卡整卡原地重建（可用性变化时用）：不重建牌组列表，滚动位置保留 */
  const replaceSettingCard = (selector: string, html: string): void => {
    const old = root.querySelector<HTMLElement>(selector);
    if (!old) return;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const next = doc.body.firstElementChild;
    if (next) old.replaceWith(document.importNode(next, true));
  };

  const refreshOptions = (): void => {
    const col = selectedCollection(state);
    const stats = col.stats;
    const flags = effective(state, stats);
    /* C4：遮罩 / 进度两项的可用性与 hint 都依赖选中牌组的 stats，勾选牌组后一起刷新。
       可用性变了要整卡重建（body 从分段控件变成「无」占位，结构不同），
       没变则只改分段与 hint，避免重绘打断滚动与焦点。 */
    const maskReady = stats.maskImages > 0;
    const progressReady = stats.scheduledCards > 0 || stats.history > 0;
    const maskCardEl = root.querySelector<HTMLElement>('[data-setting="mask"]');
    if (maskCardEl && maskCardEl.dataset.ready !== (maskReady ? '1' : '0')) {
      replaceSettingCard('[data-setting="mask"]', maskSettingCard(state, stats));
    } else {
      setSeg('apkg-mask', flags.masks ? 'keep' : 'drop');
      const maskHintEl = root.querySelector<HTMLElement>('[data-apkg-mask-hint]');
      if (maskHintEl) maskHintEl.textContent = maskHint(stats, flags.masks);
    }
    const progressCardEl = root.querySelector<HTMLElement>('[data-setting="progress"]');
    if (progressCardEl && progressCardEl.dataset.ready !== (progressReady ? '1' : '0')) {
      replaceSettingCard('[data-setting="progress"]', progressSettingCard(state, stats));
    } else {
      setSeg('apkg-progress', flags.progress ? 'keep' : 'drop');
      const progressHintEl = root.querySelector<HTMLElement>('[data-apkg-progress-hint]');
      if (progressHintEl) progressHintEl.textContent = progressHint(stats, flags.progress);
    }
  };

  /** 只改选择结果和数字，不重建牌组列表：滚动位置、已加载批次都留在原地。 */
  const refreshSelection = (): void => {
    root.querySelectorAll<HTMLInputElement>('input[data-act="apkg-deck"]').forEach((input) => {
      input.checked = state.selected.has(Number(input.dataset.id));
    });
    const nextBtn = root.querySelector<HTMLButtonElement>('[data-apkg-next]');
    if (nextBtn) {
      /* C18：不重建卡片，只重算 O(notes) 估算张数；数字与可点性同源（估算 0 → 禁用）。 */
      const cardCount = estimatedCardCount(state);
      nextBtn.disabled = cardCount === 0;
      nextBtn.textContent = cardCount ? t('apkg.next', { n: cardCount }) : t('apkg.nextShort');
    }
    const allBtn = root.querySelector<HTMLElement>('[data-apkg-all]');
    if (allBtn) {
      allBtn.textContent =
        state.selected.size === state.col.decks.length ? t('apkg.noneDecks') : t('apkg.allDecks');
    }
    const selectedEl = root.querySelector<HTMLElement>('[data-apkg-selected]');
    if (selectedEl) {
      selectedEl.textContent = t('apkg.selectedCount', {
        n: state.selected.size,
        total: state.col.decks.length,
      });
    }
    /* C4：勾选牌组会改变「保留遮罩 / 保留进度」的可用性与 hint，一并刷新 */
    refreshOptions();
  };

  const refreshPlacement = (): void => {
    setSeg('apkg-place', state.placement);
    const extra = root.querySelector<HTMLElement>('[data-place-extra]');
    if (extra) {
      setInnerMarkup(extra, placementExtraHtml(state));
      if (state.placement === 'merge') {
        extra.querySelector<HTMLInputElement>('[data-act="apkg-merge"]')?.focus();
      }
    }
  };

  const bind = (): void => {
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('input', onInput);
  };

  const onClick = (e: Event): void => {
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'apkg-cancel') {
      modal.close();
    } else if (act === 'apkg-all') {
      if (state.selected.size === state.col.decks.length) state.selected.clear();
      else state.selected = new Set(state.col.decks.map((d) => d.id));
      refreshSelection();
    } else if (act === 'apkg-mask') {
      state.keepMasks = el.dataset.value === 'keep';
      refreshOptions();
    } else if (act === 'apkg-progress') {
      state.keepProgress = el.dataset.value === 'keep';
      refreshOptions();
    } else if (act === 'apkg-place') {
      state.placement = el.dataset.value === 'merge' ? 'merge' : 'original';
      refreshPlacement();
    } else if (act === 'apkg-next') {
      next();
    }
  };

  const onChange = (e: Event): void => {
    const el = e.target as HTMLElement | null;
    if (!el?.matches('[data-act="apkg-deck"]')) return;
    const id = Number((el as HTMLInputElement).dataset.id);
    if (!Number.isFinite(id)) return;
    if ((el as HTMLInputElement).checked) state.selected.add(id);
    else state.selected.delete(id);
    refreshSelection();
  };

  const onInput = (e: Event): void => {
    const el = e.target as HTMLInputElement | null;
    if (!el?.matches('[data-act="apkg-merge"]')) return;
    state.mergeName = el.value;
  };

  const next = (): void => {
    if (!state.selected.size) {
      notice(t('apkg.noSelection'), 'warning');
      return;
    }
    const col = selectedCollection(state);
    const stats = col.stats;
    const cards = cardsFor(state, col, stats);
    if (!cards.length) {
      notice(t('apkg.noCards'), 'warning');
      return;
    }
    if (state.placement === 'merge' && !state.mergeName.trim()) {
      notice(t('apkg.mergeEmpty'), 'warning');
      return;
    }
    modal.close();
    void openPreview(state);
  };

  bind();
  attachAuto();
}

/** 开包 + 读库 + 还原遮罩，再交给设置屏。失败用通知说清楚。 */
export async function startApkgImport(
  app: App,
  dm: ReviewDataManager,
  picked: PickedApkg,
): Promise<void> {
  let pkg: ApkgPackage;
  let col: ApkgCollection;
  try {
    pkg = await readApkgPackage(picked.bytes);
    col = readApkgCollection(pkg.collection);
    await loadApkgMasks(pkg, col);
  } catch (err) {
    notice(apkgErrorMessage(err), 'warning');
    return;
  }
  if (!col.notes.length) {
    notice(t('apkg.noCards'), 'warning');
    return;
  }
  const state: SetupState = {
    app,
    dm,
    pkg,
    col,
    name: picked.name,
    selected: new Set(col.decks.map((d) => d.id)),
    keepMasks: col.stats.maskImages > 0,
    keepProgress: col.stats.scheduledCards > 0 || col.stats.history > 0,
    placement: 'original',
    mergeName: '',
  };
  openSetup(state);
}

/** 给入口层用的错误文案（ApkgError 自带人话，其它错误兜底）。 */
export function apkgErrorMessage(err: unknown): string {
  if (err instanceof ApkgError) return err.message;
  return err instanceof Error ? err.message : t('apkg.readFailed');
}
