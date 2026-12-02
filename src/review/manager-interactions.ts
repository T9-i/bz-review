/**
 * 管理页的行内浮层：详情抽屉 + 220px「更多」菜单（原型 s2 / s3）。
 *
 * 两者都只在管理页内使用：抽屉挂在 `.bzrv-page-body` 的可见区域内，
 * 菜单挂到 body 用 fixed 定位；所有关闭路径都收在一处，避免重绘后残留。
 * 仓库硬约束：禁止悬停气泡属性，禁用项的原因只在点击时用通知说明。
 */
import type { App } from 'obsidian';
import type { ReviewItem } from './data';
import { notice } from '../core/notice';
import { esc, iconSpan } from '../core/ui/str';
import { mountIcons } from '../core/ui';
import { escManager } from '../core/esc-manager';
import { markOwned } from '../core/scope';
import { topifyZ } from '../core/z-order';
import { DEFAULT_W, currentR } from './fsrs';
import { deckOf, tagsOf } from './deck';
import { cardModeLabel } from './card-mode-meta';
import { isBuried } from './card-manager';
import { t } from '../i18n';

const DAY = 86400000;

function day0(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dateText(iso: string | null | undefined): string {
  const t = new Date(String(iso ?? '')).getTime();
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
}

function rPct(it: ReviewItem): number | null {
  const r = currentR(it, DEFAULT_W);
  return r === null ? null : Math.round(r * 100);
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

/** 打开行内「更多」菜单；返回关闭函数（调用方一般不用，关闭由点外/Esc/滚动负责） */
export function openManagerRowMenu(opts: {
  anchor: HTMLElement;
  actions: readonly ManagerMenuAction[];
  onAction: (act: string) => void;
}): () => void {
  const oldScrim = document.querySelector<HTMLElement>('[data-mgr-menu-scrim]');
  const oldMenu = document.querySelector<HTMLElement>('[data-mgr-menu]');
  oldScrim?.remove();
  oldMenu?.remove();

  const scrim = createDiv();
  scrim.className = 'bzrv-mgr-menu-scrim';
  scrim.dataset.mgrMenuScrim = '1';
  markOwned(scrim);
  const menu = createDiv();
  menu.className = 'bzrv-mgr-menu';
  menu.dataset.mgrMenu = '1';
  menu.setAttribute('role', 'menu');
  markOwned(menu);
  for (const a of opts.actions) {
    if (a.sepBefore) menu.createDiv({ cls: 'bzrv-mgr-menu-sep' });
    const btn = createEl('button');
    btn.type = 'button';
    btn.className = 'bzrv-mgr-menu-item' + (a.danger ? ' is-danger' : '') + (a.disabled ? ' is-disabled' : '');
    btn.dataset.act = a.act;
    btn.setAttribute('role', 'menuitem');
    if (a.disabled) btn.setAttribute('aria-disabled', 'true');
    const ic = createSpan({ cls: 'bzrv-mgr-menu-ic' });
    const icon = document.createElement('i');
    icon.dataset.lucide = a.icon;
    ic.appendChild(icon);
    btn.appendChild(ic);
    btn.createSpan({ cls: 'bzrv-mgr-menu-txt', text: a.label });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (a.disabled) {
        notice(a.reason || '这个动作当前不可用', 'warning');
        return;
      }
      close();
      opts.onAction(a.act);
    });
    menu.appendChild(btn);
  }
  markOwned(scrim);
  document.body.appendChild(scrim);
  markOwned(menu);
  document.body.appendChild(menu);
  topifyZ(scrim, menu);
  mountIcons(menu);

  const anchor = opts.anchor.getBoundingClientRect();
  const rect = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw < 560) {
    menu.classList.add('is-sheet');
    menu.style.left = '12px';
    menu.style.right = '12px';
    menu.style.bottom = '12px';
    menu.style.width = 'auto';
    menu.style.top = 'auto';
  } else {
    const gap = 8;
    let left = anchor.left - rect.width - gap;
    if (left < gap) left = Math.min(vw - rect.width - gap, anchor.right + gap);
    let top = anchor.top + anchor.height / 2 - rect.height / 2;
    top = Math.max(gap, Math.min(vh - rect.height - gap, top));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  let closed = false;
  let armed = false;
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close();
  };
  const onScroll = (): void => {
    if (armed) close();
  };
  const onResize = (): void => {
    if (armed) close();
  };
  function close(): void {
    if (closed) return;
    closed = true;
    scrim.remove();
    menu.remove();
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onResize);
  }
  scrim.addEventListener('pointerdown', close);
  menu.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize);
  /* 开菜单时的布局回流 / scrollIntoView 会补发一次 scroll；这段宽限期只挡开菜单自身引发的滚动，
     之后的用户滚动照常关闭。 */
  window.setTimeout(() => {
    armed = true;
  }, 220);
  return close;
}

export interface ManagerDrawerHandlers {
  onEdit: () => void;
  onRegen: () => void;
  onMore: (anchor: HTMLElement) => void;
  onRemove: () => void;
  onOpenSource: () => void;
}

/** 打开行详情抽屉；host 传 `.bzrv-page-body`，抽屉只盖住可见内容区 */
export function openManagerDrawer(opts: {
  app: App;
  item: ReviewItem;
  host: HTMLElement;
  handlers: ManagerDrawerHandlers;
}): () => void {
  const { item, host, handlers } = opts;
  const old = host.querySelector<HTMLElement>('[data-mgr-drawer]');
  old?.remove();
  host.classList.add('is-mgr-drawer');

  const scrim = createDiv();
  scrim.className = 'bzrv-mgr-drawer-scrim';
  scrim.dataset.mgrDrawerScrim = '1';
  const drawer = createEl('aside');
  drawer.className = 'bzrv-mgr-drawer';
  drawer.dataset.mgrDrawer = '1';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'true');

  const card = item.card;
  const mode = card ? cardModeLabel((card.mode ?? 'flashcard') as Parameters<typeof cardModeLabel>[0]) : '笔记';
  const title = card?.displayTitle || item.name || String(card?.text ?? '').slice(0, 40) || item.filePath;
  const deck = deckOf(item);
  const sub = [deck, card?.chapterTitle].filter(Boolean).join(' · ');
  const front = card
    ? card.qa?.q || card.frontHint || String(card.text ?? '').slice(0, 160)
    : item.name;
  const back = card
    ? card.qa?.a || String(card.text ?? '') || ''
    : '';
  const comment = card?.comment || '';
  const r = rPct(item);
  const tags = tagsOf(item);
  const hist = (item.reviewHistory || []).slice(-3).reverse();
  const stability = Number(item.stability);
  const difficulty = Number(item.difficulty);

  drawer.innerHTML = `
    <div class="bzrv-mgr-drawer-head">
      <div class="bzrv-mgr-drawer-kick">${card ? t('drawer.card') : t('drawer.note')} · ${esc(mode)}</div>
      <div class="bzrv-mgr-drawer-title">${esc(title)}</div>
      <div class="bzrv-mgr-drawer-sub">${esc(sub)}</div>
      <button class="bzrv-mgr-drawer-x" data-drawer-act="close"><span class="bzrv-sr-only">${t('drawer.close')}</span><span aria-hidden="true">×</span></button>
    </div>
    <div class="bzrv-mgr-drawer-body">
      <div class="bzrv-mgr-drawer-tabs"><button class="is-on" data-drawer-pane="front">${t('drawer.front')}</button><button data-drawer-pane="back">${t('drawer.back')}</button></div>
      <div class="bzrv-mgr-drawer-prev" data-drawer-preview>
        <div class="bzrv-mgr-drawer-pane is-on" data-pane="front"><div class="bzrv-mgr-drawer-quote">${esc(front)}</div><div class="bzrv-mgr-drawer-meta">${esc(t('drawer.waiting', { mode }))}</div></div>
        <div class="bzrv-mgr-drawer-pane" data-pane="back"><div class="bzrv-mgr-drawer-quote is-small">${esc(back || t('drawer.noAnswer'))}</div>${comment ? `<div class="bzrv-mgr-drawer-answer">${esc(t('drawer.thought', { text: comment }))}</div>` : ''}</div>
      </div>
      <div class="bzrv-mgr-drawer-sec"><h4>${t('drawer.memory')}</h4><div class="bzrv-mgr-drawer-grid">
        <div class="bzrv-mgr-drawer-stat"><b>${esc(dueLine(item))}</b><span>${t('drawer.nextDue')}</span></div>
        <div class="bzrv-mgr-drawer-stat"><b>${Number.isFinite(stability) ? t('drawer.dayUnit', { n: stability.toFixed(1) }) : '—'}</b><span>${t('drawer.stability')}</span></div>
        <div class="bzrv-mgr-drawer-stat"><b>${Number.isFinite(difficulty) ? `${difficulty.toFixed(1)} / 10` : '—'}</b><span>${t('drawer.difficulty')}</span></div>
        <div class="bzrv-mgr-drawer-stat"><b>${t('mgr.reviewTimes', { n: Number(item.totalReviews) || 0 })}</b><span>${item.lastReviewed ? t('drawer.lastReview', { date: dateText(item.lastReviewed) }) : t('drawer.neverReviewed')}</span></div>
      </div></div>
      <div class="bzrv-mgr-drawer-sec"><h4>${t('drawer.recent')}</h4><div class="bzrv-mgr-drawer-hist">${
        hist.length
          ? hist.map((h) => `<div class="bzrv-mgr-drawer-hrow"><time>${esc(dateText(h.timestamp))}</time><span class="bzrv-mgr-drawer-rate">${esc(ratingText(h.rating))}</span><em>${h.R != null ? `R ${Math.round(Number(h.R) * 100)}%` : '—'}</em></div>`).join('')
          : `<div class="bzrv-mgr-drawer-empty">${t('drawer.noHistory')}</div>`
      }</div></div>
      <div class="bzrv-mgr-drawer-sec"><h4>${t('drawer.belong')}</h4><div class="bzrv-mgr-drawer-tags"><span class="bzrv-mgr-drawer-tag is-deck">${esc(deck)}</span>${tags.map((tag) => `<span class="bzrv-mgr-drawer-tag">${esc(tag)}</span>`).join('')}</div><div class="bzrv-mgr-drawer-source">${esc(card ? t('drawer.source', { source: [card.bookTitle || 'Reader', card.chapterTitle].filter(Boolean).join(' · ') }) : t('drawer.file', { path: item.filePath }))}</div></div>
    </div>
    <div class="bzrv-mgr-drawer-acts">
      <button class="bzrv-btn bzrv-btn--primary" data-drawer-act="edit">${iconSpan('pencil', 'bzrv-mgr-ic')}${card ? t('drawer.edit') : t('drawer.openSource')}</button>
      <div class="bzrv-mgr-drawer-row2">
        <button class="bzrv-btn" data-drawer-act="regen"${card ? '' : ' disabled'}>${iconSpan('sparkles', 'bzrv-mgr-ic')}${t('drawer.regen')}</button>
        <button class="bzrv-btn" data-drawer-act="more">${iconSpan('ellipsis', 'bzrv-mgr-ic')}${t('drawer.more')}</button>
      </div>
      <button class="bzrv-mgr-drawer-danger" data-drawer-act="remove">${t('drawer.remove')}</button>
    </div>`;
  host.appendChild(scrim);
  host.appendChild(drawer);

  const escHandle = escManager.register('bzrv-review-mgr-drawer', {
    isVisible: () => drawer.isConnected,
    close: () => close(),
  });
  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    escHandle.unregister();
    scrim.remove();
    drawer.remove();
    host.classList.remove('is-mgr-drawer');
  }
  scrim.addEventListener('pointerdown', close);
  drawer.addEventListener('pointerdown', (e) => e.stopPropagation());
  drawer.querySelectorAll<HTMLElement>('[data-drawer-pane]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const pane = tab.dataset.drawerPane;
      drawer.querySelectorAll<HTMLElement>('[data-drawer-pane]').forEach((x) => x.classList.toggle('is-on', x === tab));
      drawer.querySelectorAll<HTMLElement>('[data-drawer-preview] [data-pane]').forEach((x) => x.classList.toggle('is-on', x.getAttribute('data-pane') === pane));
    });
  });
  drawer.querySelectorAll<HTMLElement>('[data-drawer-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = btn.dataset.drawerAct;
      if (act === 'close') return close();
      if (act === 'edit') {
        close();
        if (card) handlers.onEdit();
        else handlers.onOpenSource();
        return;
      }
      if (act === 'regen') {
        if (!card) return;
        close();
        handlers.onRegen();
        return;
      }
      if (act === 'more') {
        handlers.onMore(btn);
        return;
      }
      if (act === 'remove') {
        close();
        handlers.onRemove();
      }
    });
  });
  return close;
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
