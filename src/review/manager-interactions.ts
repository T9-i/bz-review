/**
 * 管理页与队列共用的条目菜单。
 *
 * 2026-12-02：改用 Obsidian 内置 `Menu`，桌面右键、移动端长按都走宿主菜单；
 * 不再自绘 220px 浮层，避免和 Obsidian 原生菜单两套观感。
 */
import { Menu } from 'obsidian';
import type { ReviewItem } from './data';
import { esc } from '../core/ui/str';
import { deckOf, tagsOf } from './deck';
import { cardModeLabel } from './card-mode-meta';
import { isBuried } from './card-manager';
import { openRichDialog } from './manager-dialog-shell';
import { cardTitleOf } from './card-title';
import { formatLocalDayOf } from './format-date';
import { t } from '../i18n';

const DAY = 86400000;
/** 宿主原生菜单挂在 body；管理面板自身 z-index 更高，菜单必须抬到面板之上 */
const NATIVE_MENU_Z = '100020';

function day0(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dateText(iso: string | null | undefined): string {
  /* P28：原来 toLocaleDateString(undefined, …) 跟系统 locale 走——英文界面 + 中文系统
     会在这里冒出中文日期。统一走 format-date 的本地日格式。 */
  return formatLocalDayOf(iso ?? '');
}

function dueLine(it: ReviewItem): string {
  if (it.suspended) return t('mgr.suspended');
  if (isBuried(it)) return t('mgr.buriedUntil', { date: dateText(it.buriedUntil) });
  if (it.completed || it.isCompleted) return t('due.done');
  if (it.isMissing) return t('due.missing');
  if (!it.nextReviewDate) return t('due.pending');
  const diff = Math.round((day0(new Date(it.nextReviewDate).getTime()) - day0(Date.now())) / DAY);
  if (diff < 0) return `${t('mgr.overdueDays', { n: -diff })} · ${dateText(it.nextReviewDate)}`;
  if (diff === 0) return `${t('mgr.dueToday')} · ${dateText(it.nextReviewDate)}`;
  if (diff === 1) return `${t('mgr.dueTomorrow')} · ${dateText(it.nextReviewDate)}`;
  return `${dateText(it.nextReviewDate)} · ${t('mgr.inDays', { n: diff })}`;
}

export interface ManagerMenuAction {
  act: string;
  label: string;
  icon: string;
  disabled?: boolean;
  reason?: string;
  danger?: boolean;
  sepBefore?: boolean;
}

/**
 * 宿主原生菜单挂在 body 上，Esc 会先被插件面板的键盘处理看到，导致菜单关闭的同时
 * 整个面板也退出。菜单开着时在捕获阶段拦下 Esc，只关菜单。
 */
export function guardNativeMenuEscape(menu: Menu): () => void {
  const menuEl = (menu as unknown as { dom?: HTMLElement }).dom;
  let done = false;
  const cleanup = (): void => {
    if (done) return;
    done = true;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onDown, true);
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    cleanup();
    menu.hide();
  };
  /* 菜单项点击 / 点外关闭不一定触发 onHide，补一条 pointerdown 清理；
     否则守卫会一直吞掉后续 Esc，让面板关不掉。 */
  const onDown = (ev: PointerEvent): void => {
    const target = ev.target;
    if (menuEl && target instanceof Node && menuEl.contains(target)) return;
    window.setTimeout(cleanup, 0);
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onDown, true);
  /* onHide 可能在原生菜单自己的 Escape 处理里同步触发；此时若立刻摘监听，
     同一个 Escape 还会继续冒泡到面板的 escManager，把面板一并关掉。
     延后一拍清理，让当前这次 Escape 仍由守卫拦住。 */
  menu.onHide(() => window.setTimeout(cleanup, 0));
  return cleanup;
}

/** 打开条目菜单；桌面用右键坐标，移动端长按用触点坐标。 */
export function openManagerRowMenu(opts: {
  anchor?: HTMLElement;
  point?: { x: number; y: number };
  actions: readonly ManagerMenuAction[];
  onAction: (act: string) => void;
}): () => void {
  const menu = new Menu();
  const menuEl = (menu as unknown as { dom?: HTMLElement }).dom;
  if (menuEl) menuEl.style.zIndex = NATIVE_MENU_Z;
  const releaseMenu = guardNativeMenuEscape(menu);
  for (const a of opts.actions) {
    if (a.sepBefore) menu.addSeparator();
    menu.addItem((item) => {
      item.setTitle(a.label);
      if (a.icon) item.setIcon(a.icon);
      item.setDisabled(!!a.disabled);
      if (a.danger) item.setWarning(true);
      item.onClick(() => {
        releaseMenu();
        opts.onAction(a.act);
      });
    });
  }
  if (opts.point) {
    menu.showAtPosition({ x: Math.round(opts.point.x), y: Math.round(opts.point.y) });
  } else if (opts.anchor) {
    const rect = opts.anchor.getBoundingClientRect();
    menu.showAtPosition({
      x: Math.round(rect.left),
      y: Math.round(rect.bottom + 4),
      width: Math.round(rect.width),
    });
  }
  return () => {
    releaseMenu();
    menu.hide();
  };
}

export interface ManagerDrawerHandlers {
  onEdit: () => void;
  onRegen: () => void;
  onRemove: () => void;
  onOpenSource: () => void;
}

/**
 * 打开条目详情。2026-12-02 起从右侧抽屉改为居中弹窗，壳与 s4–s10 共用
 * `.bzrv-mgd-*`，不再让同一个管理页出现两种弹窗语言。
 */
export function openManagerDrawer(opts: {
  item: ReviewItem;
  handlers: ManagerDrawerHandlers;
}): () => void {
  const { item, handlers } = opts;
  const card = item.card;
  const mode = card ? cardModeLabel(card.mode ?? 'flashcard') : t('mgr.noteMode');
  const deck = deckOf(item);
  /* 体检 P13：原来大标题与副标题同源（都取「书名 · 章节」），弹窗上同一句写两遍。
     标题优先用卡上的短标题/问句（cardTitleOf，含挖空句 ___ 回填），副标题只留来源；
     没有 qa / displayTitle 的老卡会回落到「书名 · 章节」，这时标题改用正面内容截断，
     保证两行不是同一句。 */
  const source = card
    ? [String(card.bookTitle ?? '').trim(), String(card.chapterTitle ?? '').trim()].filter(Boolean).join(' · ')
    : deck;
  const front = card
    ? card.qa?.q || card.frontHint || String(card.text ?? '').slice(0, 220)
    : item.name;
  const cardTitle = card ? cardTitleOf(card) : item.name;
  const title = cardTitle && cardTitle !== source ? cardTitle : front.slice(0, 60) || item.filePath;
  const sub = source;
  const back = card
    ? card.qa?.a || String(card.text ?? '') || ''
    : '';
  const comment = card?.comment || '';
  const tags = tagsOf(item);
  const hist = (item.reviewHistory || []).slice(-4).reverse();
  const histHasR = hist.some((h) => h.R != null);
  const stability = Number(item.stability);
  const difficulty = Number(item.difficulty);

  const bodyHtml = `<div class="bzrv-mgr-detail">
    <div class="bzrv-mgr-detail-tabs"><button class="is-on" data-drawer-pane="front">${t('drawer.front')}</button><button data-drawer-pane="back">${t('drawer.back')}</button></div>
    <div class="bzrv-mgr-detail-prev" data-drawer-preview>
      <div class="bzrv-mgr-detail-pane is-on" data-pane="front"><div class="bzrv-mgr-detail-quote">${esc(front)}</div><div class="bzrv-mgr-detail-meta">${esc(t('drawer.waiting', { mode }))}</div></div>
      <div class="bzrv-mgr-detail-pane" data-pane="back"><div class="bzrv-mgr-detail-quote is-small">${esc(back || t('drawer.noAnswer'))}</div>${comment ? `<div class="bzrv-mgr-detail-answer">${esc(t('drawer.thought', { text: comment }))}</div>` : ''}</div>
    </div>
    <div class="bzrv-mgr-detail-sec"><h4>${t('drawer.memory')}</h4><div class="bzrv-mgr-detail-grid">
      <div class="bzrv-mgr-detail-stat"><b>${esc(dueLine(item))}</b><span>${t('drawer.nextDue')}</span></div>
      <div class="bzrv-mgr-detail-stat"><b>${Number.isFinite(stability) ? t('drawer.dayUnit', { n: stability.toFixed(1) }) : '—'}</b><span>${t('drawer.stability')}</span></div>
      <div class="bzrv-mgr-detail-stat"><b>${Number.isFinite(difficulty) ? `${difficulty.toFixed(1)} / 10` : '—'}</b><span>${t('drawer.difficulty')}</span></div>
      <div class="bzrv-mgr-detail-stat"><b>${t('mgr.reviewTimes', { n: Number(item.totalReviews) || 0 })}</b><span>${item.lastReviewed ? t('drawer.lastReview', { date: dateText(item.lastReviewed) }) : t('drawer.neverReviewed')}</span></div>
    </div></div>
    <div class="bzrv-mgr-detail-sec"><h4>${t('drawer.recent')}</h4><div class="bzrv-mgr-detail-hist">${
      hist.length
        ? hist.map((h) => `<div class="bzrv-mgr-detail-hrow"><time>${esc(dateText(h.timestamp))}</time><span class="bzrv-mgr-detail-rate">${esc(ratingText(h.rating))}</span>${histHasR && h.R != null ? `<em>R ${Math.round(Number(h.R) * 100)}%</em>` : ''}</div>`).join('')
        : `<div class="bzrv-mgr-detail-empty">${t('drawer.noHistory')}</div>`
    }</div></div>
    <div class="bzrv-mgr-detail-sec"><h4>${t('drawer.belong')}</h4><div class="bzrv-mgr-detail-tags"><span class="bzrv-mgr-detail-tag is-deck">${esc(deck)}</span>${tags.map((tag) => `<span class="bzrv-mgr-detail-tag">${esc(tag)}</span>`).join('')}</div><div class="bzrv-mgr-detail-source">${esc(card ? t('drawer.source', { source: [card.bookTitle || 'Reader', card.chapterTitle].filter(Boolean).join(' · ') }) : t('drawer.file', { path: item.filePath }))}</div></div>
  </div>`;

  let closeDialog = (): void => {};
  const dialog = openRichDialog({
    kicker: card ? t('drawer.card') : t('drawer.note'),
    title,
    sub,
    size: 'wide',
    bodyHtml,
    actions: [
      { label: t('drawer.remove'), kind: 'danger', onClick: () => { closeDialog(); handlers.onRemove(); } },
      { label: t('drawer.regen'), icon: 'sparkles', disabled: !card, onClick: () => { if (!card) return; closeDialog(); handlers.onRegen(); } },
      { label: card ? t('drawer.edit') : t('drawer.openSource'), kind: 'primary', icon: 'pencil', onClick: () => { closeDialog(); if (card) handlers.onEdit(); else handlers.onOpenSource(); } },
    ],
  });
  closeDialog = dialog.close;

  dialog.body.querySelectorAll<HTMLElement>('[data-drawer-pane]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const pane = tab.dataset.drawerPane;
      dialog.body.querySelectorAll<HTMLElement>('[data-drawer-pane]').forEach((x) => x.classList.toggle('is-on', x === tab));
      dialog.body.querySelectorAll<HTMLElement>('[data-drawer-preview] [data-pane]').forEach((x) => x.classList.toggle('is-on', x.getAttribute('data-pane') === pane));
    });
  });
  return dialog.close;
}

function ratingText(rating: string): string {
  switch (rating) {
    case 'again':
      return t('drawer.rating.again');
    case 'hard':
      return t('drawer.rating.hard');
    case 'good':
      return t('drawer.rating.good');
    case 'easy':
      return t('drawer.rating.easy');
    default:
      return rating || '—';
  }
}
