/**
 * 复习渲染纯层（issue 253：markup 单源收编，ADR-0104/0106 范式）
 *
 * markup 唯一出处：三区队列（头行/工具行/开始本轮条/三区列/底部信息行/空态宿主）、
 * 整窗冲刺（头行/加载/题卡/本轮队列/结果卡/结算屏）、难度弹窗、悬浮迷你评级条。
 * 插件 ui.ts / sprint.ts 消费同一份（旧评审壳已退役，ADR-0276）。
 *
 * 纯度契约（纯度现为约定）：import 图仅限本域 + 零模块级可变状态；
 * 禁 obsidian/moment/core 服务。日期一律「now 参数注入」——可测、可重放。
 */
import { emptyHtmlStr, esc, iconSpan, stripTitleMarks } from '../core/ui/str';
import { localeTag, t } from '../i18n/strings';
import type { ReviewItem } from './data';
import { TRASH_LIMIT, TRASH_TTL_DAYS, type TrashEntry } from './trash';
import { applyFilter, deckOf, tagsOf, type ItemFilter } from './deck';
import { isBuried, isHiddenFromQueue } from './card-manager';
import { cardModeLabel } from './card-mode-meta';
import { isWholeNoteCard } from './note-source';
import type { BookSummary } from './book-summary';
import { DEFAULT_W, currentR as fsrsCurrentR } from './fsrs';
import { partitionQueue, etaTextOf, isEarlyDue, isDueToday } from './queue';
import { compareReviewLoad } from './stats';
import { ratingName } from '../i18n/strings';
import { ratingKeys } from './keys';
import { formatLocalDayOf } from './format-date';

/** 题面结构面（对齐 quiz-core/manager 的 QuizQuestion；此处只读 markup 所需字段） */
interface QuestionLike {
  question: string;
  options: string[];
  correctIndices: number[];
  explain?: string;
}

// C4/A8：本地 ESC_MAP + esc() + icon() 已删——转义/图标占位收编 core/ui/str 单源
// （esc / iconSpan `<i data-lucide>`；mountIcons 按 [data-lucide] 属性兑现、class 原样保留，
// 与标签名无关，样式均挂 .bzrv-ic/.bzrv-q-ic/.bzrv-sprint-ic 类，span→i 无行为差异）。
// 原 icon() 默认类 bzrv-q-ic 的调用点改为 iconSpan(name, 'bzrv-q-ic')。

/** 对错标记（lucide check/x 占位；尺寸随 .bzrv-mark-state 字号档） */
export function markHtml(kind: 'ok' | 'bad', size: '' | 'lg' = ''): string {
  if (kind === 'ok') return `<span class="bzrv-mark-state ok ${size}"><i data-lucide="check"></i></span>`;
  return `<span class="bzrv-mark-state bad ${size}"><i data-lucide="x"></i></span>`;
}

// ==================== 到期/阶段口径 ====================

/** 未来倒计时口径单源（F4）：>0 的毫秒差 → 天/小时/分钟档「N 后」文案。
 *  dueLabelOf 到期标签与 sprint 结果卡「下次 N 后」共用——分钟档 Math.max(1,…)
 *  保底「1 分钟后」，短间隔不再被天数档吞成假「1 天后」 */
export function futureInLabel(diffMs: number): string {
  const days = Math.floor(diffMs / 86400000);
  const hours = Math.floor((diffMs % 86400000) / 3600000);
  if (days > 0) return t('due.inDays', { n: days });
  if (hours > 0) return t('due.inHours', { n: hours });
  return t('due.inMinutes', { n: Math.max(1, Math.floor(diffMs / 60000)) });
}

/** 到期标签（missing → 文件缺失；无排期 → 待定；未来按 天/小时/分钟；其余已逾期） */
export function dueLabelOf(item: ReviewItem, now: number = Date.now()): { label: string; cls: string } {
  if (item.isMissing) return { label: t('due.missing'), cls: 'is-missing' };
  if (item.isCompleted) return { label: t('due.done'), cls: 'is-done' };
  if (!item.nextReviewDate) return { label: t('due.pending'), cls: 'is-future' };
  const diff = new Date(item.nextReviewDate).getTime() - now;
  if (diff > 0) return { label: futureInLabel(diff), cls: 'is-future' };
  return { label: t('due.overdue'), cls: 'is-overdue' };
}

/** 是否可做题（到期：逾期/今天；已完成/挂起/未来 → 不可） */
export function isPlayable(item: ReviewItem, now: number = Date.now()): boolean {
  if (item.isMissing || item.isCompleted || item.completed) return false;
  if (!item.nextReviewDate) return false;
  /* 「今天到期但时刻还没到」也算可点：三区列把它放在「今天到期」栏，
     「开始本轮」也明确会提前纳入它（还会弹一条「已提前纳入本轮」）。
     两处口径必须一致——否则列表上那张卡点是没反应的，用户只会以为坏了。 */
  return new Date(item.nextReviewDate).getTime() <= now || isDueToday(item);
}

/** 当前保留率 %（与调度排期同权重源；无 lastReviewed 的新卡 → null）。公式单源 fsrs.currentR */
export function currentRPct(item: ReviewItem, w: number[] = DEFAULT_W, now: number = Date.now()): number | null {
  const R = fsrsCurrentR(item, w, now);
  return R === null ? null : Math.round(R * 100);
}

/**
 * 成熟度档位（FSRS-7 无阶梯，按复习次数分 5 档）——全仓单源：
 * 卡片徽标、分析面板阶石图、统计弹窗阶段分布共用同一套边界，改一处三处同步。
 */
export function maturityLevel(reviews: number): number {
  const n = Number.isFinite(reviews) ? Math.max(0, Math.floor(reviews)) : 0;
  return n <= 1 ? 1 : n <= 3 ? 2 : n <= 7 ? 3 : n <= 15 ? 4 : 5;
}

/** 成熟度档位标签（0-based 索引，对应 maturityLevel 的 Lv.1-5）。 */
export const MATURITY_LABELS = ['新卡 0-1次', '2-3次', '4-7次', '8-15次', '16+次'] as const;

/** 卡片右上阶段号（FSRS-7 无阶梯；按复习次数给一个成熟度档位） */
export function stageNum(item: ReviewItem): string {
  if (item.isMissing) return t('tag.suspended');
  return `FSRS Lv.${maturityLevel(item.totalReviews || (item.reviewHistory || []).length)}`;
}

/** 阶段标签（FSRS=R% 分档色 / 未首次复习=新卡 / 已完成） */
export function stageTagHtml(item: ReviewItem, w: number[] = DEFAULT_W, now: number = Date.now()): string {
  if (item.completed) return `<span class="bzrv-q-tag is-done">${t('due.done')}</span>`;
  const r = currentRPct(item, w, now);
  if (r !== null) {
    const cls = r >= 90 ? 'r-high' : r >= 70 ? 'r-mid' : 'r-low';
    return `<span class="bzrv-q-tag is-r ${cls}">R=${r}%</span>`;
  }
  return `<span class="bzrv-q-tag is-r">${t('tag.new')}</span>`;
}

/** 列内排序（置顶 → R 升序 → 到期时间；无 R 的新卡视为最低优先级靠后。
 *  G4：R 口径权重与卡片展示同源——queueViewHtml 透传 ctx.w（拟合权重），
 *  硬编码 DEFAULT_W 会让排序与卡片 R=xx% 值对不上） */
export function sortColumn(items: ReviewItem[], now: number = Date.now(), w: number[] = DEFAULT_W): ReviewItem[] {
  return items.slice().sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    const ra = a.phase === 'fsrs' && a.stability ? currentRPct(a, w, now) ?? 999 : 999;
    const rb = b.phase === 'fsrs' && b.stability ? currentRPct(b, w, now) ?? 999 : 999;
    if (ra !== rb) return ra - rb;
    return new Date(a.nextReviewDate || 0).getTime() - new Date(b.nextReviewDate || 0).getTime();
  });
}

// ==================== 三区队列视图 ====================

/** 头行常驻图标的身份。抽成单源：面板头与 bz-reader 嵌入的外置动作栏共用，
 *  不然两处各写一份，迟早出现「一边叫数据、一边叫统计」或顺序漂移。
 *  2026-12-02（二改）：创建升成头行图标，统计收进「更多」；四颗 = 创建 / 筛选 / 更多 / 设置。 */
export const PANEL_HEAD_ACTS = ['create', 'filter', 'more', 'settings'] as const;
export type PanelHeadAct = (typeof PANEL_HEAD_ACTS)[number];

/** 「更多」菜单里的入口：批量选择 + 已移出 + 统计 + 按书档案 + 关闭。
 *  顶栏已有的创建 / 筛选 / 设置仍留在清单里，但标记 is-head-dup：桌面由 CSS 收起，
 *  手机头栏放不下，只靠这几项兜底（窄屏没有第二个入口）。
 *  2026-12-02（二改）：统计从页签收回菜单；创建升级成头行图标。 */
export const MORE_MENU_ACTS = ['create', 'batch', 'trash', 'stats', 'books', 'filter', 'settings', 'close'] as const;
export type MoreMenuAct = (typeof MORE_MENU_ACTS)[number];

/** 嵌入 reader 时菜单要补回的页：宿主没有这排页签，不补就进不去 */
export const EMBED_MENU_PAGES = ['manager', 'arch'] as const;
export type EmbedMenuPage = (typeof EMBED_MENU_PAGES)[number];

/** 菜单里能出现的全部动作：常驻项 + 嵌入态补的页 */
export type MenuAct = MoreMenuAct | EmbedMenuPage;

/** data-act → 对应内置页；filter/more/create/close 是就地动作，没有「当前页」概念 */
const ACT_PAGE: Readonly<Partial<Record<PanelHeadAct | MenuAct, string>>> = {
  trash: 'trash',
  books: 'books',
  settings: 'settings',
  manager: 'manager',
  arch: 'arch',
  stats: 'stats',
};

/** 某颗图标此刻是否高亮。纯函数：外置动作栏与菜单项的高亮同步复用同一口径，不另写一套 if。 */
export function panelActIsOn(act: PanelHeadAct | MenuAct, activePage?: string | null): boolean {
  const page = ACT_PAGE[act];
  return !!page && page === activePage;
}

/** 下拉菜单里的一项：图标 + 标题（2026-12-02 二改去掉副标题，一行 30px 更紧凑）。
 *  dup=true 的是顶栏已有入口的副本：桌面不画，窄屏才显形。 */
function moreMenuItem(
  act: MenuAct, title: string, icon: string, opts: { dup?: boolean; activePage?: string | null } = {},
): string {
  const cls = `bzrv-more-item${act === 'close' ? ' is-danger' : ''}${opts.dup ? ' is-head-dup' : ''}${panelActIsOn(act, opts.activePage) ? ' is-on' : ''}`;
  return `<button type="button" class="${cls}" data-act="${act}">${iconSpan(icon, 'bzrv-more-item-ic')}<span class="bzrv-more-item-txt"><span class="bzrv-more-item-title">${title}</span></span></button>`;
}

/** 嵌入 reader 时补回的页（宿主没有页签栏，管理 / 已完成只能从这里进） */
function embedMenuItems(activePage?: string | null): string {
  return `<div class="bzrv-more-group">${t('more.group.pages')}</div>
  ${moreMenuItem('manager', t('nav.manager'), 'layout-grid', { activePage })}
  ${moreMenuItem('arch', t('nav.arch'), 'folder-check', { activePage })}`;
}

/** 「更多」下拉菜单的内容（动作组 + 统计 + 关闭）。
 *  挂在 .bzrv-panel-head-btns 内、more 按钮旁，开合由 ui.bindPanelHead 管；
 *  默认 hidden，纯 HTML 不碰 DOM。桌面上只有顶栏没有的入口（批量选择 / 已移出 /
 *  统计 / 按书档案 / 关闭），创建 / 筛选 / 设置三项标记为 is-head-dup 由 CSS 收起；
 *  手机头栏只留 more 一颗，这三项照常显形兜底。全菜单只在关闭前留一条分隔线。
 *  embed=true 时补回管理 / 已完成（宿主动作栏没有这排页签）。 */
export function panelMoreMenuHtml(activePage?: string | null, opts?: { embed?: boolean }): string {
  return `<div class="bzrv-more-menu" hidden>
  <div class="bzrv-more-group">${t('more.group.review')}</div>
  ${moreMenuItem('create', t('more.create'), 'plus', { dup: true, activePage })}
  ${moreMenuItem('batch', t('more.batch'), 'square-check-big', { activePage })}
  <div class="bzrv-more-group">${t('more.group.records')}</div>
  ${moreMenuItem('trash', t('more.trash'), 'archive-restore', { activePage })}${opts?.embed ? embedMenuItems(activePage) : ''}
  <div class="bzrv-more-group">${t('more.group.insight')}</div>
  ${moreMenuItem('stats', t('nav.stats'), 'chart-column', { activePage })}
  ${moreMenuItem('books', t('more.books'), 'book-open', { activePage })}
  <div class="bzrv-more-group is-head-dup">${t('more.group.tools')}</div>
  ${moreMenuItem('filter', t('more.filter'), 'list-filter', { dup: true, activePage })}
  ${moreMenuItem('settings', t('more.settings'), 'settings', { dup: true, activePage })}
  <div class="bzrv-more-sep"></div>
  ${moreMenuItem('close', t('nav.close'), 'x', { activePage })}
</div>`;
}

/**
 * 只生成头行图标按钮（不含 .bzrv-panel-head-btns 外壳），给面板头与嵌入门面复用。
 * 可读名只用 sr-only，HTML 里绝不写 aria-label / title——悬停提示由 ui.bindPanelHead
 * 用 Obsidian 的 setTooltip 在挂载后补（2026-12-02 用户点名要，属硬约束 10 的单点豁免，
 * 只这四颗头行图标，别扩散到别处）。
 * 头行四颗（创建 / 筛选 / 更多 / 设置）+ 默认隐藏的下拉菜单。
 */
export function panelHeadBtnsHtml(activePage?: string | null, opts?: { embed?: boolean }): string {
  const on = (act: PanelHeadAct): string => (panelActIsOn(act, activePage) ? ' is-on' : '');
  return `<button data-act="create" class="bzrv-icon-btn bzrv-head-create"><span class="bzrv-sr-only">${t('more.create')}</span>${iconSpan('plus', 'bzrv-q-ic')}</button>
<button data-act="filter" class="bzrv-icon-btn"><span class="bzrv-sr-only">${t('more.filter')}</span>${iconSpan('list-filter', 'bzrv-q-ic')}</button>
<button data-act="more" class="bzrv-icon-btn bzrv-more-btn${on('more')}"><span class="bzrv-sr-only">${t('more.moreSr')}</span>${iconSpan('more-vertical', 'bzrv-q-ic')}</button>${panelMoreMenuHtml(activePage, opts)}
<button data-act="settings" class="bzrv-icon-btn${on('settings')}"><span class="bzrv-sr-only">${t('more.settings')}</span>${iconSpan('settings', 'bzrv-q-ic')}</button>`;
}

/** 顶部页签：队列 / 管理 / 已完成。
 *  2026-12-02（三改）用户口径：第一个页签的文字由「复习」改成「队列」，
 *  仍只留三个带图标的页签；创建在右侧图标，统计在「更多」。
 *  顺序是用户定的，挪动前先问。 */
export const HEAD_TABS = ['home', 'manager', 'arch'] as const;
export type HeadTab = (typeof HEAD_TABS)[number];

/** 页签图标（lucide 名）：队列=回环箭头、管理=宫格、已完成=带勾文件夹 */
const TAB_ICON: Record<HeadTab, string> = {
  home: 'rotate-ccw',
  manager: 'layout-grid',
  arch: 'folder-check',
};

function headTabsHtml(activePage?: string | null): string {
  const on = (tab: HeadTab): string => {
    if (tab === 'home') return activePage ? '' : ' is-on';
    return activePage === tab ? ' is-on' : '';
  };
  const label: Record<HeadTab, string> = {
    home: t('nav.queue'),
    manager: t('nav.manager'),
    arch: t('nav.arch'),
  };
  return `<nav class="bzrv-head-tabs">${HEAD_TABS.map((tab) =>
    `<button type="button" class="bzrv-stutab${on(tab)}" data-act="${tab}">${iconSpan(TAB_ICON[tab], 'bzrv-stutab-ic')}<span class="bzrv-stutab-label">${label[tab]}</span></button>`,
  ).join('')}</nav>`;
}

/**
 * 面板头行（主列表与内置页共用）。
 *
 * 2026-12-02 用户拍板（三改）：页签只留「队列、管理、已完成」三项并各带图标，
 * 头栏去掉底色，选中态改成与头栏底线重叠的下划线；日期副题去掉；
 * 右侧四颗图标 = 创建 / 筛选 / 更多 / 设置，悬停出 Obsidian 原生提示。
 * 嵌入 bz-reader 时整条页签由宿主画，这里按 .bzrv-head-tabs 整体收起。
 */
export function panelHeadHtml(opts: { activePage?: string } = {}): string {
  return `
      <div class="bzrv-panel-head">
        ${headTabsHtml(opts.activePage)}
        <span class="bzrv-panel-head-sp"></span>
        <div class="bzrv-panel-head-btns">
          ${panelHeadBtnsHtml(opts.activePage)}
        </div>
      </div>`;
}

export interface QueueViewCtx {
  now?: number;
  showArchived?: boolean;
  /** R 阈值（提前复习判定；与开始本轮同源） */
  rThreshold?: number;
  /** 调度权重源（拟合权重；缺省回退 DEFAULT_W） */
  w?: number[];
  /** 回收站条数（0/缺省不显示入口——没删过东西时多一个入口只是噪音） */
  trashCount?: number;
  /** 筛选说明（空 = 没筛选）；状态条上显示并给「清除」 */
  filterText?: string;
  /** 批量选择模式：卡片左侧出勾选位，底部换批量操作条 */
  selectMode?: boolean;
  /** 已选条目（filePath 集合） */
  selected?: ReadonlySet<string>;
  /** 当前内置页：页签与菜单项高亮（点页签 / 图标直接切页，不再 toggle 回主列表） */
  activePage?: string;
  /** 筛选区展开（批 8：不再弹窗，就地展开在头行下面） */
  filterOpen?: boolean;
  /** 当前筛选（展开时回填控件） */
  filter?: ItemFilter;
  /** 可选牌组（展开时给下拉；由调用方 collectFacets 算好） */
  decks?: readonly string[];
  /** 首屏每列最多先画多少张；缺省全画（测试/导出保持原样）。滚到底由 UI 追加下一批。 */
  renderFirst?: number;
}

/* 筛选下拉的选项文案每次渲染时取 t()：模块级常量会把首次加载的语言冻住，
   切到英文后下拉仍是中文（真机踩过）。 */
function kindOpts(): ReadonlyArray<readonly [string, string]> {
  return [
    ['all', t('filter.allTypes')],
    ['note', t('filter.notesOnly')],
    ['card', t('filter.highlightsOnly')],
  ];
}
function statusOpts(): ReadonlyArray<readonly [string, string]> {
  return [
    ['all', t('filter.anyState')],
    ['overdue', t('filter.overdueOnly')],
    ['today', t('filter.todayOnly')],
    ['future', t('filter.futureOnly')],
    ['hidden', t('filter.hiddenOnly')],
  ];
}

function optsHtml(opts: ReadonlyArray<readonly [string, string]>, cur: string): string {
  return opts
    .map(([v, label]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`)
    .join('');
}

function colHead(count: number, name: string): string {
  return `<div class="bzrv-q-col-head"><span class="cnt">${count}</span><span class="name">${name}</span></div>`;
}

export function cardHtml(item: ReviewItem, ctx: QueueViewCtx = {}): string {
  const now = ctx.now ?? Date.now();
  const w = ctx.w ?? DEFAULT_W;
  const due = dueLabelOf(item, now);
  const canPlay = isPlayable(item, now) && !item.isMissing;
  const title = item.isCompleted ? `<s>${esc(item.name)}</s>` : esc(item.name);
  const selectMode = ctx.selectMode === true;
  const picked = selectMode && !!ctx.selected?.has(item.filePath);
  const cls = [
    'bzrv-q-card',
    item.isOverdue ? 'danger' : '',
    item.isCompleted ? 'done' : '',
    canPlay ? '' : 'no',
    item.isMissing ? 'missing' : '',
    selectMode ? 'is-selecting' : '',
    picked ? 'is-picked' : '',
  ].join(' ').trim();
  const tags = [
    /* 类型标签。两类条目在队列里长得一模一样，用户分不清「被讨厌的勇气」是那篇
       笔记、而「被讨厌的勇气 · 第一夜」是书里的一条划线——点进去才发现不一样。 */
    item.kind === 'card'
      ? `<span class="bzrv-q-tag is-kind-card">${t('tag.kind.highlight')}</span>`
      : `<span class="bzrv-q-tag is-kind-note">${t('tag.kind.note')}</span>`,
    item.isMissing
      ? `<span class="bzrv-q-tag is-missing">${t('due.missing')}</span>`
      : `<span class="bzrv-q-tag ${due.cls}">${due.label}</span>`,
    // R 阈值提前复习卡挂「提前」tag（与开始本轮同口径，落「今天」列）。
    /* 体检 P6：逾期卡（以及今天就到期的卡）不再挂「提前」——一个是迟到、一个是
       提前排入，两个相反标签并排只会让人不知道该信哪个。口径与 queue.ts 的
       earlyDueOnly 完全一致：提前 = 非逾期、非今日到期、R 低于阈值。 */
    !item.isMissing && !item.isOverdue && !isDueToday(item) && isEarlyDue(item, ctx.rThreshold ?? 0.9, w)
      ? `<span class="bzrv-q-tag is-early">${t('tag.early')}</span>`
      : '',
    // V1 原型拍板（issue 253）：待重做旗标显性化——挂红 tag 提示「这题忘了要重做」
    item.pendingRedo && !item.isCompleted ? `<span class="bzrv-q-tag is-redo">${t('tag.redo')}</span>` : '',
    /* 卡片右上角已写「FSRS Lv.n」，这里再挂一条阶段 tag 是同一句话说两遍。
       已完成显示「已完成」，故只在未完成且非活跃卡时补一条口径说明。 */
    item.completed || item.phase === 'fsrs' ? stageTagHtml(item, w, now) : '',
  ].join('');
  /* 批量选择时左侧出勾选位：点卡片 = 选中/取消，不再打开笔记（否则一碰就跳走，根本选不了） */
  const check = selectMode
    ? `<span class="bzrv-q-check ${picked ? 'is-on' : ''}" aria-hidden="true">${picked ? '✓' : ''}</span>`
    : '';
  return `
      <div class="${cls}" data-id="${item.id}" data-path="${esc(item.filePath)}" role="button" tabindex="${canPlay || item.isMissing ? '0' : '-1'}" aria-disabled="${canPlay ? 'false' : 'true'}">
        ${check}
        <div class="bzrv-q-card-top"><span class="bzrv-q-card-title">${title}</span><span class="bzrv-q-card-stage">${item.isMissing ? t('tag.suspended') : stageNum(item)}</span></div>
        <div class="bzrv-q-card-meta">${tags}</div>
      </div>`;
}

/** 续画卡片（不含空态）。队列列滚到底时由 AutoList 逐批调用，只追加不清空。 */
export function queueCardsHtml(items: readonly ReviewItem[], ctx: QueueViewCtx = {}): string {
  return items.map((it) => cardHtml(it, ctx)).join('');
}

/** 一列的首屏：画前 renderFirst 张，后面留哨兵给 UI 自动续画。 */
function queueColumnBody(items: ReviewItem[], ctx: QueueViewCtx, key: string): string {
  const limit = ctx.renderFirst ?? Number.POSITIVE_INFINITY;
  const first = Number.isFinite(limit) ? items.slice(0, Math.max(0, limit)) : items;
  const body = first.length ? queueCardsHtml(first, ctx) : emptyHtmlStr('inbox', t('filter.emptyLevel'));
  const more = items.length > first.length ? `<div class="bzrv-auto-sentinel" data-q-sentinel="${key}"></div>` : '';
  return `<div class="bzrv-q-list" data-q-host="${key}">${body}</div>${more}`;
}

/** 三区队列整视图（头行 + 开始本轮条 + 三区列/归档列 + 底部信息行）；搜索框已退役（issue 254 迭代） */
export function queueViewHtml(items: ReviewItem[], ctx: QueueViewCtx = {}): string {
  const now = ctx.now ?? Date.now();
  const w = ctx.w ?? DEFAULT_W;
  const rt = ctx.rThreshold ?? 0.9;
  const full: QueueViewCtx = { ...ctx, now, w, rThreshold: rt };
  const col = partitionQueue(items, rt, w);

  const head = panelHeadHtml({ activePage: ctx.activePage });

  /* 筛选区（就地展开，替代原来那个 Obsidian 原生弹窗）：关键字一行、三个下拉一行。
     控件带 data-fld，事件在 ui.bindQueueEvents 里绑；改完即时生效，没有「应用」这一步。 */
  const deckOpts = [
    `<option value=""${!ctx.filter?.deck ? ' selected' : ''}>${t('filter.allDecks')}</option>`,
    ...(ctx.decks ?? []).slice(0, 40).map((d) => `<option value="${esc(d)}"${ctx.filter?.deck === d ? ' selected' : ''}>${esc(d)}</option>`),
  ].join('');
  const filterPanel = ctx.filterOpen
    ? `<div class="bzrv-q-filter">
        <input class="bzrv-input bzrv-q-filter-q" data-fld="q" value="${esc(String(ctx.filter?.query ?? ''))}" placeholder="${t('filter.searchPlaceholder')}" />
        <div class="bzrv-q-filter-row">
          <select class="bzrv-input" data-fld="kind">${optsHtml(kindOpts(), String(ctx.filter?.kind ?? 'all'))}</select>
          <select class="bzrv-input" data-fld="deck">${deckOpts}</select>
          <select class="bzrv-input" data-fld="status">${optsHtml(statusOpts(), String(ctx.filter?.status ?? 'all'))}</select>
          <button class="bzrv-btn bzrv-btn--ghost" data-act="filter-clear">${t('filter.clear')}</button>
          <button class="bzrv-btn bzrv-btn--ghost" data-act="filter-close">${t('filter.collapse')}</button>
        </div>
      </div>`
    : '';

  // 空库 → 头行 + 引导条 + 空态宿主（uiEmpty 由 ui.ts 挂载并绑两条路动作）
  if (!items.length) {
    /* 一条都没有的时候说「今日已清空」是骗人的——第一次装、刚清空计划都落在这里，
       用户会以为自己今天已经复习完了。这里只说事实 + 下一步能做什么。 */
    const strip = '';
    /* 空计划 + 已移出里有东西 = 刚把最后几条删掉。这时候不给入口，用户就只剩
       「去设置里翻」一条路——把入口留在空态下面。 */
    const emptyFooter =
      (ctx.trashCount ?? 0) > 0
        ? `<div class="bzrv-q-footer">
        <span class="bzrv-q-fitem bzrv-touch-target--lg" data-act="trash"><span class="bzrv-sr-only">${t('footer.trashSr')}</span>
          ${iconSpan('archive-restore', 'bzrv-q-ic')}<span class="lbl">${t('footer.trashCount', { n: ctx.trashCount ?? 0 })}</span>
        </span>
      </div>`
        : '';
    return `<div class="bzrv-q-view">${head}${filterPanel}${strip}<div class="bzrv-q-cols bzrv-q-empty-wrap"><div data-empty-host></div></div>${emptyFooter}</div>`;
  }

  // 2026-11-20 用户拍板：只有**有逾期**才能开始本轮复习。
  // 以前按「逾期∪今日到期∪R 阈值提前」出按钮，导致没有逾期、只有今天到期也能开一轮。
  // 这里只管按钮可见性；startRoundSprint() 里另有一道同样的门控，别只拦界面。
  const hasOverdue = col.overdue.length > 0;
  const clearToday = col.overdue.length + col.today.length === 0;
  const futureCount = col.future.length;
  // V1 原型拍板（issue 253）：归档视图状态条 = 绿点 +「已完成复习」+ 回队列指引（旧态误用红点「开始本轮」）
  const strip = ctx.showArchived
    ? `<div class="bzrv-q-strip">
        <span class="bzrv-q-strip-dot ok"></span>
        <strong>${t('strip.archived')}</strong>
      </div>`
    : clearToday
      ? `<div class="bzrv-q-strip">
        <span class="bzrv-q-strip-dot ok"></span>
        <strong>${t('strip.cleared')}</strong>
        <span class="bzrv-q-strip-txt">${futureCount ? t('panel.futureCount', { n: futureCount }) : t('panel.nothingDue')}</span>
      </div>`
      : !hasOverdue
        ? `<div class="bzrv-q-strip">
        <span class="bzrv-q-strip-dot ok"></span>
        <strong>${t('strip.noOverdue')}</strong>
        <span class="bzrv-q-strip-txt">${t('strip.noOverdueHint', { n: col.today.length })}</span>
      </div>`
        : `<div class="bzrv-q-strip">
        <span class="bzrv-q-strip-dot"></span>
        <strong>${t('strip.plan')}</strong>
        <span class="bzrv-q-strip-txt">${t('strip.planHint', { today: col.today.length, overdue: col.overdue.length })}</span>
        <button class="bzrv-btn bzrv-btn--primary" data-act="begin">${t('panel.startRound')}</button>
      </div>`;

  // V1 拍板：列内排序 置顶 → R 升序 → 到期（sortColumn；G4：透传 ctx.w 与卡片 R 展示同权重源）
  const body = ctx.showArchived
    ? `<div class="bzrv-q-cols"><div class="bzrv-q-col done">${colHead(col.done.length, t('due.done'))}${queueColumnBody(sortColumn(col.done, now, w), full, 'done')}</div></div>`
    : `<div class="bzrv-q-cols">
          <div class="bzrv-q-col danger">${colHead(col.overdue.length, t('panel.colOverdue'))}${queueColumnBody(sortColumn(col.overdue, now, w), full, 'overdue')}</div>
          <div class="bzrv-q-col warn">${colHead(col.today.length, t('panel.colToday'))}${queueColumnBody(sortColumn(col.today, now, w), full, 'today')}</div>
          <div class="bzrv-q-col future">${colHead(col.future.length, t('panel.colFuture'))}${queueColumnBody(sortColumn(col.future, now, w), full, 'future')}</div>
        </div>`;

  // 底部信息行：整行可点（归档 → 切换归档；统计 → 打开分布），无引导小字
  // 归档态：左下角变「返回队列」提醒钮（issue 254 迭代拍板），点击即回队列
  /* 「比固定间隔少 N 次」（2026-11-16）：动态抗遗忘到底省了多少，一直是句形容词。
     现在把它算成一个数摆在主界面上——用户不用点进统计弹窗才看得到。
     只在「有足够样本 + 确实更省」时出现：省 0 次或反而更多时不写，免得变成
     一句自嘲。 */
  const loadCmp = compareReviewLoad(items);
  const savedItem =
    loadCmp && loadCmp.notes >= 3 && loadCmp.saved > 0
      ? `<i class="sep"></i>
        <span class="bzrv-q-fitem"><span class="bzrv-sr-only">${t('footer.savedSr', { n: loadCmp.fixed })}</span>
          ${iconSpan('trending-down', 'bzrv-q-ic')}<span class="lbl">${t('footer.saved', { n: loadCmp.saved })}</span>
        </span>`
      : '';
  /* 「已完成」只数真的复习完了的。col.done 里还混着挂起（文件缺失）的条目——
     直接拿它的长度当完成数，会让「已完成 2 篇」里藏着一条早就丢了文件的记录。 */
  /* 归档态才需要「返回队列」——批量选择已收进更多菜单，普通队列底栏不再放它。 */
  const archItem = ctx.showArchived
    ? `<span class="bzrv-q-fitem bzrv-touch-target--lg is-back" data-act="arch"><span class="bzrv-sr-only">${t('footer.backSr')}</span>
        ${iconSpan('undo-2', 'bzrv-q-ic')}<span class="lbl">${t('footer.back')}</span>
      </span>`
    : '';
  /* 底栏入口只在真有东西时出现（头行那颗图标常驻）：没删过东西的人不需要多一行 0 条，
     删过的人则必须有地方把东西捞回来（以前只有几秒的 toast 撤销，错过就没了）。 */
  const trashItem = (ctx.trashCount ?? 0) > 0
    ? `<span class="bzrv-q-fitem bzrv-touch-target--lg" data-act="trash"><span class="bzrv-sr-only">${t('footer.trashSr')}</span>
        ${iconSpan('archive-restore', 'bzrv-q-ic')}<span class="lbl">${t('footer.trashCount', { n: ctx.trashCount ?? 0 })}</span>
      </span>`
    : '';
  /* 成就单列一页（2026-11-20 二轮）：入口收进更多菜单，桌面与手机同一份；
     底栏只留真的需要一眼看到的东西（返回队列 / 已移出 / 连续天数）。 */
  const footerItems: string[] = [];
  if (archItem) footerItems.push(archItem);
  if (trashItem) footerItems.push(trashItem);
  if (savedItem) footerItems.push(savedItem.replace(/^\s*<i class="sep"><\/i>\s*/, ''));
  const footer = footerItems.length
    ? `<div class="bzrv-q-footer">${footerItems.join('<i class="sep"></i>')}</div>`
    : '';

  /* 筛选条：说清楚「列表被筛过、开始本轮不受影响」——不说的话，用户会以为
     筛选后开始本轮只复习筛出来的那些，结果被多塞了一堆条目。 */
  const filterBar = ctx.filterText
    ? `<div class="bzrv-q-strip is-filter">
        <span class="bzrv-q-strip-dot warn"></span>
        <strong>${t('filter.active')}</strong>
        <span class="bzrv-q-strip-txt">${esc(ctx.filterText)} ${t('filter.activeHint', { n: items.length })}</span>
        <button class="bzrv-btn bzrv-btn--ghost" data-act="filter-clear">${t('filter.clear')}</button>
      </div>`
    : '';
  /* 批量条：按钮就三个，删除明确写「移出计划」并说明进回收站，
     免得有人以为这个动作不可逆。 */
  const batchBar = ctx.selectMode
    ? `<div class="bzrv-q-strip is-batch">
        <strong>${t('batch.selected', { n: ctx.selected?.size ?? 0 })}</strong>
        <span class="bzrv-q-strip-txt">${t('batch.hint')}</span>
        <button class="bzrv-btn" data-act="batch-postpone">${t('batch.postpone')}</button>
        <button class="bzrv-btn" data-act="batch-delete">${t('batch.delete')}</button>
        <button class="bzrv-btn bzrv-btn--ghost" data-act="batch-cancel">${t('common.cancel')}</button>
      </div>`
    : '';

  return `<div class="bzrv-q-view">${head}${filterPanel}${filterBar}${batchBar}${strip}${body}${footer}</div>`;
}

// ==================== 按书档案视图（高级档 bookReport） ====================

/** 百分比：算不出给破折号，不拿 0 冒充 */
function bookPct(v: number | null): string {
  return v == null ? '—' : `${Math.round(v * 100)}%`;
}

export interface BooksViewCtx {
  now?: number;
  /** 首屏最多先画多少组；缺省全画（测试保持原样）。滚到底由 UI 追加下一批。 */
  renderFirst?: number;
}

/**
 * 按书 / 按章节档案。分组与指标全部来自 book-summary 的纯结果，这里只负责 markup。
 * 中文书名排序统一走 Intl.Collator('zh-CN')；空库给一句人话，不渲染一张只有表头的空表。
 */
export function booksViewHtml(summaries: readonly BookSummary[], ctx: BooksViewCtx = {}): string {
  /* 本地日期（toISOString 是 UTC，东八区凌晨会显示前一天）。 */
  const dnow = new Date(ctx.now ?? Date.now());
  const day = `${dnow.getFullYear()}-${String(dnow.getMonth() + 1).padStart(2, '0')}-${String(dnow.getDate()).padStart(2, '0')}`;
  if (!summaries.length) {
    return `<div class="bzrv-book-view"><div class="bzrv-book-empty">${t('books.empty')}</div></div>`;
  }
  const sorted = sortBookSummaries(summaries);
  const limit = ctx.renderFirst ?? Number.POSITIVE_INFINITY;
  const first = Number.isFinite(limit) ? sorted.slice(0, Math.max(0, limit)) : sorted;
  const groups = bookGroupsHtml(first);
  const more =
    sorted.length > first.length ? `<div class="bzrv-auto-sentinel" data-book-sentinel></div>` : '';
  return `<div class="bzrv-book-view">
    <div class="bzrv-book-head">${t('books.head', { groups: sorted.length, day })}</div>
    <div class="bzrv-book-list" data-book-host>${groups}</div>${more}
  </div>`;
}

/** 按书档案的排序（单源）：书在前、笔记在后；同类型按书名，再按活跃数降序。 */
export function sortBookSummaries(summaries: readonly BookSummary[]): BookSummary[] {
  const collator = new Intl.Collator('zh-CN');
  return summaries.slice().sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === 'book' ? -1 : 1) ||
      collator.compare(a.book, b.book) ||
      b.active - a.active
  );
}

/** 书组（不含列表壳）。首屏与滚到底续画共用这一份。 */
export function bookGroupsHtml(summaries: readonly BookSummary[]): string {
  return summaries.map(bookGroupHtml).join('');
}

function bookGroupHtml(s: BookSummary): string {
  const unit = s.kind === 'book' ? t('books.cards') : t('books.notesUnit');
  const weak = s.weak.length ? s.weak.map((e) => `${esc(e.name)}（${bookPct(e.r)}）`).join('、') : '—';
  const strong = s.strong.length ? s.strong.map((e) => `${esc(e.name)}（${bookPct(e.r)}）`).join('、') : '—';
  const chapter = s.kind === 'book' ? `<span class="bzrv-book-stat">${t('books.chapters')} <b>${s.chapters}</b></span>` : '';
  return `<div class="bzrv-book-group" data-book="${esc(s.book)}">
        <div class="bzrv-book-title"><span class="bzrv-book-name">${esc(s.book)}</span><span class="bzrv-book-kind">${s.kind === 'book' ? t('books.book') : t('books.note')}</span></div>
        <div class="bzrv-book-stats">
          <span class="bzrv-book-stat"><b>${s.total}</b> ${unit}</span>
          ${chapter}
          <span class="bzrv-book-stat">${t('books.active')} <b>${s.active}</b></span>
          <span class="bzrv-book-stat">${t('books.done')} <b>${s.done}</b></span>
          <span class="bzrv-book-stat">${t('books.avgR')} <b>${bookPct(s.avgR)}</b></span>
          <span class="bzrv-book-stat">${t('books.forgot')} <b>${bookPct(s.againRate)}</b></span>
          <span class="bzrv-book-stat">${t('books.ratings')} <b>${s.reviews}</b> ${t('books.times')}</span>
          <span class="bzrv-book-stat">${t('books.overdue')} <b>${s.overdue}</b></span>
        </div>
        <div class="bzrv-book-mem">
          <span class="bzrv-book-weak">${t('books.weakest')}${weak}</span>
          <span class="bzrv-book-strong">${t('books.strongest')}${strong}</span>
        </div>
      </div>`;
}

// ==================== 卡片管理器视图（高级档 cardManager） ====================

export interface ManagerViewCtx {
  now?: number;
  filter?: ItemFilter;
  /** 可选牌组（由调用方 collectFacets 算好） */
  decks?: readonly string[];
  /** 可选标签（由调用方 collectFacets 算好，不含 #） */
  tags?: readonly string[];
  /** 首屏最多先画多少行；缺省全画（测试保持原样）。滚到底由 UI 追加下一批。 */
  renderFirst?: number;
  /** 已展开的牌组。管理页默认全部收起，这里只记用户手动展开的组。 */
  expanded?: readonly string[];
  /** 批量模式与已选路径 */
  bulk?: boolean;
  selected?: readonly string[];
  /** 列表排序：到期 / 名称 / 复习次数 */
  sort?: 'due' | 'name' | 'reviews';
  /** 分类：按牌组收起的摘要卡；卡牌：平铺卡片网格 */
  layout?: 'category' | 'cards';
}

export interface ManagerStats {
  total: number;
  active: number;
  overdue: number;
  hidden: number;
  buried: number;
  done: number;
  missing: number;
  retention: number | null;
  load7: number;
  today: number;
  /** 逾期 / 今天 / 1-3 天 / 4-7 天，用于负荷条 */
  segments: [number, number, number, number];
}

const MGR_DAY = 86400000;

function mgrStartOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 自然日差：正数 = 未来第 N 天，负数 = 逾期 N 天 */
function mgrDayDiff(iso: string | null | undefined, now: number): number | null {
  const t = new Date(String(iso ?? '')).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.round((mgrStartOfDay(t) - mgrStartOfDay(now)) / MGR_DAY);
}

function mgrDateText(iso: string | null | undefined): string {
  /* P28：统一走 format-date 的本地日格式（原 toLocaleDateString(localeTag(), {month:'long'})
     是第四套写法，中文出「12月4日」但英文/中文系统口径各自不同）。 */
  return formatLocalDayOf(iso ?? '');
}

function mgrStatusOf(it: ReviewItem, now: number): 'active' | 'hidden' | 'done' | 'missing' {
  if (it.isMissing) return 'missing';
  if (it.completed || it.isCompleted) return 'done';
  if (isHiddenFromQueue(it, { now })) return 'hidden';
  return 'active';
}

/** 管理总览的状态口径统一在这里算，渲染与测试共用一份 */
export function managerStatsOf(items: readonly ReviewItem[], now: number = Date.now()): ManagerStats {
  let active = 0;
  let overdue = 0;
  let hidden = 0;
  let buried = 0;
  let done = 0;
  let missing = 0;
  let load7 = 0;
  let today = 0;
  let rs = 0;
  let rn = 0;
  const segments: [number, number, number, number] = [0, 0, 0, 0];
  for (const it of items) {
    const state = mgrStatusOf(it, now);
    if (state === 'active') {
      active += 1;
      const diff = mgrDayDiff(it.nextReviewDate, now);
      if (diff !== null && diff < 0) overdue += 1;
      if (diff !== null && diff >= 0 && diff < 7) {
        load7 += 1;
        if (diff === 0) today += 1;
        segments[diff === 0 ? 1 : diff <= 3 ? 2 : 3] += 1;
      }
      if (diff !== null && diff < 0) segments[0] += 1;
    } else if (state === 'hidden') {
      hidden += 1;
      if (isBuried(it, { now })) buried += 1;
    } else if (state === 'done') {
      done += 1;
    } else {
      missing += 1;
    }
    if (state === 'done') {
      const r = currentRPct(it, DEFAULT_W, now);
      if (r !== null) {
        rs += r;
        rn += 1;
      }
    }
  }
  /* 已完成条目的留存率；一条都没复习过时退回全库 R，不拿 0 冒充 */
  if (!rn) {
    for (const it of items) {
      const r = currentRPct(it, DEFAULT_W, now);
      if (r !== null) {
        rs += r;
        rn += 1;
      }
    }
  }
  return {
    total: items.length,
    active,
    overdue,
    hidden,
    buried,
    done,
    missing,
    retention: rn ? Math.round(rs / rn) : null,
    load7,
    today,
    segments,
  };
}

function mgrStatusLabel(status: string): string {
  if (status === 'active') return t('mgr.statActive');
  if (status === 'hidden') return t('mgr.statHidden');
  if (status === 'done') return t('mgr.statDone');
  if (status === 'missing') return t('mgr.statMissing');
  return t('mgr.statAll');
}

function mgrDueOf(it: ReviewItem, now: number): { main: string; sub: string; cls: string } {
  if (it.suspended) {
    return {
      main: t('mgr.suspended'),
      sub: t('mgr.scheduleWas', { date: mgrDateText(it.nextReviewDate) || t('mgr.noDate') }),
      cls: 'is-hidden-state',
    };
  }
  if (isBuried(it, { now })) {
    const diff = mgrDayDiff(it.buriedUntil, now);
    return {
      main: t('mgr.buriedUntil', { date: mgrDateText(it.buriedUntil) }),
      sub: diff === 1 ? t('mgr.backTomorrow') : t('mgr.backInDays', { n: Math.max(1, diff ?? 1) }),
      cls: 'is-hidden-state',
    };
  }
  if (it.completed || it.isCompleted) {
    const r = currentRPct(it, DEFAULT_W, now);
    return { main: t('due.done'), sub: r === null ? '' : t('mgr.retentionShort', { pct: r }), cls: 'is-done-state' };
  }
  if (it.isMissing) return { main: t('due.missing'), sub: t('mgr.readOnly'), cls: 'is-missing-state' };
  if (!it.nextReviewDate) return { main: t('due.pending'), sub: '', cls: 'is-future' };
  const diff = mgrDayDiff(it.nextReviewDate, now);
  const date = mgrDateText(it.nextReviewDate);
  if (diff === null) return { main: t('due.pending'), sub: '', cls: 'is-future' };
  if (diff < 0) return { main: t('mgr.overdueDays', { n: -diff }), sub: date, cls: 'is-danger' };
  if (diff === 0) return { main: t('mgr.dueToday'), sub: date, cls: 'is-today' };
  if (diff === 1) return { main: t('mgr.dueTomorrow'), sub: date, cls: 'is-future' };
  return { main: date, sub: t('mgr.inDays', { n: diff }), cls: 'is-future' };
}

function mgrRowHtml(it: ReviewItem, ctx: { now: number; selected: readonly string[] }): string {
  const { now } = ctx;
  const state = mgrStatusOf(it, now);
  const due = mgrDueOf(it, now);
  const r = currentRPct(it, DEFAULT_W, now);
  const pct = r === null ? 0 : Math.max(0, Math.min(100, r));
  const rCls = r === null ? 'is-empty' : pct >= 80 ? 'is-high' : pct >= 65 ? 'is-mid' : 'is-low';
  /* 2026-12-05 用户口径：没有复习数据时不写右侧的「—」，但进度槽要保留（0% 也是一条
     可读的进度轨道）；百分比位留空占宽，保证所有行的槽起止位置一致。 */
  const rr = `<div class="bzrv-mgr-rr ${rCls}"><span class="bzrv-mgr-rbar"><i style="width:${pct}%"></i></span><em>${r === null ? '' : `${pct}%`}</em></div>`;
  const name = esc(it.card?.displayTitle || it.name || String(it.card?.text ?? '').slice(0, 28) || it.filePath);
  /* 整篇笔记卡仍按「笔记」显示，而不是因为它已经是 card 就算划线卡 */
  const mode = it.card && !isWholeNoteCard(it.card)
    ? cardModeLabel(it.card.mode ?? 'flashcard')
    : t('mgr.noteMode');
  const chapter = String(it.card?.chapterTitle ?? '').trim();
  const reviews = Number(it.totalReviews) || (it.reviewHistory || []).length;
  const sub = [chapter, mode, t('mgr.reviewTimes', { n: reviews })].filter(Boolean).join(' · ');
  const badges: string[] = [`<span class="bzrv-mgr-bdg is-mode">${esc(mode)}</span>`];
  if (it.card?.manual) badges.push(`<span class="bzrv-mgr-bdg">${t('mgr.manual')}</span>`);
  if (it.card?.reverseOf) badges.push(`<span class="bzrv-mgr-bdg">${t('mgr.reverseBadge')}</span>`);
  if (state === 'done') badges.push(`<span class="bzrv-mgr-bdg is-done">${t('due.done')}</span>`);
  for (const tag of tagsOf(it).slice(0, 2)) badges.push(`<span class="bzrv-mgr-bdg">${esc(tag)}</span>`);
  const icon = it.isMissing
    ? 'file-question'
    : state === 'done'
      ? 'check-circle-2'
      : it.card?.mode === 'media' || it.card?.mode === 'occlusion'
        ? 'image'
        : it.card?.mode === 'quiz'
          ? 'list-checks'
      : it.card && !isWholeNoteCard(it.card)
        ? 'book-marked'
        : 'notebook-pen';
  const selected = ctx.selected.includes(it.filePath);
  const stateExtra = it.suspended ? ' is-suspended' : isBuried(it, { now }) ? ' is-buried' : state === 'done' ? ' is-completed' : state === 'missing' ? ' is-missing' : '';
  return `<div class="bzrv-mgr-row is-${state}${stateExtra}${selected ? ' is-sel' : ''}" data-mgr-item="1" data-path="${esc(it.filePath)}" data-id="${esc(it.id)}">
    <button class="bzrv-mgr-ck" data-mgr-check="${esc(it.filePath)}" aria-pressed="${selected ? 'true' : 'false'}"><span class="bzrv-sr-only">${selected ? t('mgr.unselect') : t('mgr.select')}</span><i data-lucide="check"></i></button>
    <span class="bzrv-mgr-tic">${iconSpan(icon, 'bzrv-mgr-ic')}</span>
    <div class="bzrv-mgr-rmain">
      <div class="bzrv-mgr-rtitle"><span class="bzrv-mgr-name">${name}</span></div>
      <div class="bzrv-mgr-rsub">${esc(sub)}</div>
    </div>
    <div class="bzrv-mgr-rbadges">${badges.join('')}</div>
    <div class="bzrv-mgr-rdue ${due.cls}"><b>${esc(due.main)}</b><span>${esc(due.sub)}</span></div>
    ${rr}
  </div>`;
}

/** 管理器行（不含列表壳）。首屏与滚到底续画共用这一份，避免两套行样式分叉。 */
export function managerRowsHtml(
  items: readonly ReviewItem[],
  ctx: Pick<ManagerViewCtx, 'now' | 'selected'> = {},
): string {
  const now = ctx.now ?? Date.now();
  const selected = ctx.selected ?? [];
  return items.map((it) => mgrRowHtml(it, { now, selected })).join('');
}

/**
 * 管理器的排序口径。
 *
 * 到期排序不能再按「状态 rank」分段：挂起只会改 `suspended`，不会改
 * `nextReviewDate`，一旦把 hidden 整体排到 active 后面，用户点完挂起就会
 * 看着卡片跳到列表末尾。这里只按到期时间排，状态留给行内徽标表达；
 * 已完成 / 文件缺失才沉底。
 */
function mgrSortItems(items: readonly ReviewItem[], sort: 'due' | 'name' | 'reviews'): ReviewItem[] {
  const dueKey = (it: ReviewItem): number => {
    if (it.isMissing) return Number.MAX_SAFE_INTEGER - 1;
    if (it.completed || it.isCompleted) return Number.MAX_SAFE_INTEGER - 2;
    const ts = new Date(String(it.nextReviewDate ?? '')).getTime();
    return Number.isFinite(ts) && ts > 0 ? ts : Number.MAX_SAFE_INTEGER - 3;
  };
  return items.slice().sort((a, b) => {
    if (sort === 'name') return String(a.name).localeCompare(String(b.name), localeTag());
    if (sort === 'reviews') {
      const diff = (Number(b.totalReviews) || 0) - (Number(a.totalReviews) || 0);
      return diff || String(a.name).localeCompare(String(b.name), localeTag());
    }
    const diff = dueKey(a) - dueKey(b);
    return diff || String(a.name).localeCompare(String(b.name), localeTag());
  });
}

function mgrCardBadges(it: ReviewItem, now: number, state: string): string {
  const mode = it.card && !isWholeNoteCard(it.card)
    ? cardModeLabel(it.card.mode ?? 'flashcard')
    : t('mgr.noteMode');
  const out = [`<span class="bzrv-mgr-bdg is-mode">${esc(mode)}</span>`];
  if (state === 'done') out.push(`<span class="bzrv-mgr-bdg is-done">${t('due.done')}</span>`);
  for (const tag of tagsOf(it).slice(0, 2)) out.push(`<span class="bzrv-mgr-bdg">${esc(tag)}</span>`);
  return out.join('');
}

function mgrCardHtml(it: ReviewItem, ctx: { now: number; selected: readonly string[] }): string {
  const { now } = ctx;
  const state = mgrStatusOf(it, now);
  const due = mgrDueOf(it, now);
  const deck = deckOf(it) || t('deck.ungrouped');
  const name = esc(it.card?.displayTitle || it.name || String(it.card?.text ?? '').slice(0, 48) || it.filePath);
  const mode = it.card && !isWholeNoteCard(it.card)
    ? cardModeLabel(it.card.mode ?? 'flashcard')
    : t('mgr.noteMode');
  const chapter = String(it.card?.chapterTitle ?? '').trim();
  const reviews = Number(it.totalReviews) || (it.reviewHistory || []).length;
  const sub = [chapter, mode, t('mgr.reviewTimes', { n: reviews })].filter(Boolean).join(' · ');
  const selected = ctx.selected.includes(it.filePath);
  const stateExtra = it.suspended ? ' is-suspended' : isBuried(it, { now }) ? ' is-buried' : state === 'done' ? ' is-completed' : state === 'missing' ? ' is-missing' : '';
  return `<article class="bzrv-mgr-card is-${state}${stateExtra}${selected ? ' is-sel' : ''}" data-mgr-item="1" data-path="${esc(it.filePath)}" data-id="${esc(it.id)}">
    <div class="bzrv-mgr-card-top">
      <button class="bzrv-mgr-ck" data-mgr-check="${esc(it.filePath)}" aria-pressed="${selected ? 'true' : 'false'}"><span class="bzrv-sr-only">${selected ? t('mgr.unselect') : t('mgr.select')}</span><i data-lucide="check"></i></button>
      <span class="bzrv-mgr-card-deck">${esc(deck)}</span>
      <span class="bzrv-mgr-sp"></span>
    </div>
    <div class="bzrv-mgr-card-title">${name}</div>
    <div class="bzrv-mgr-card-sub">${esc(sub)}</div>
    <div class="bzrv-mgr-card-foot">
      <div class="bzrv-mgr-rbadges">${mgrCardBadges(it, now, state)}</div>
      <span class="bzrv-mgr-sp"></span>
      <div class="bzrv-mgr-rdue ${due.cls}"><b>${esc(due.main)}</b><span>${esc(due.sub)}</span></div>
    </div>
  </article>`;
}

/** 卡牌布局的行（不含网格壳）。 */
export function managerCardsHtml(
  items: readonly ReviewItem[],
  ctx: Pick<ManagerViewCtx, 'now' | 'selected'> = {},
): string {
  const now = ctx.now ?? Date.now();
  const selected = ctx.selected ?? [];
  return items.map((it) => mgrCardHtml(it, { now, selected })).join('');
}

function mgrStatusOptsMgr(): ReadonlyArray<readonly [string, string]> {
  return [
    ['all', t('mgr.statAll')],
    ['active', t('mgr.statActive')],
    ['hidden', t('mgr.statHidden')],
    ['done', t('mgr.statDone')],
    ['missing', t('mgr.statMissing')],
  ];
}

/**
 * 卡片管理器：状态总览 + 可叠加筛选 + 分类摘要 / 卡牌网格 + 行内详情入口。
 * 动作仍由 ui.ts 绑定；这里只负责结构，状态判定复用 card-manager / deck 的纯函数。
 */
export function managerViewHtml(items: readonly ReviewItem[], ctx: ManagerViewCtx = {}): string {
  const now = ctx.now ?? Date.now();
  const f: ItemFilter = ctx.filter ?? {};
  const filterCount = [
    String(f.query ?? '').trim(),
    f.kind && f.kind !== 'all' ? f.kind : '',
    String(f.deck ?? '').trim(),
    String(f.tag ?? '').trim(),
    f.status && f.status !== 'all' ? f.status : '',
  ].filter(Boolean).length;
  const sort = ctx.sort ?? 'due';
  const layout = ctx.layout ?? 'category';
  /* 渲染 API 缺省保持展开（测试 / 导出路径不变）；管理页显式传空 Set
     才是「打开就全部收起」。 */
  const expanded = ctx.expanded ? new Set(ctx.expanded) : null;
  const bulk = !!ctx.bulk;
  const selected = ctx.selected ?? [];
  const stats = managerStatsOf(items, now);
  const shown = applyFilter(items, f);
  const deckOpts = [
    `<option value="">${t('mgr.allDecks')}</option>`,
    ...(ctx.decks ?? [])
      .slice(0, 80)
      .map((d) => `<option value="${esc(d)}"${f.deck === d ? ' selected' : ''}>${esc(d)}</option>`),
  ].join('');
  const tagOpts = [
    `<option value="">${t('mgr.allTags')}</option>`,
    ...(ctx.tags ?? [])
      .slice(0, 80)
      .map((tag) => `<option value="${esc(tag)}"${f.tag === tag ? ' selected' : ''}>${esc(tag)}</option>`),
  ].join('');

  const statBtn = (key: string, n: number, label: string, hint: string, cls = ''): string =>
    `<button class="bzrv-mgr-stat${(f.status ?? 'all') === key ? ' is-on' : ''} ${cls}" data-mgr-status="${key}">
      <b>${n}</b><span>${label}</span>${hint ? `<i>${hint}</i>` : ''}
    </button>`;

  const segTotal = stats.segments[0] + stats.segments[1] + stats.segments[2] + stats.segments[3];
  const totalPct = (n: number): number => (segTotal ? Math.round((n / segTotal) * 100) : 0);
  const statRow = `<div class="bzrv-mgr-stats">
    ${statBtn('all', stats.total, t('mgr.statAll'), '')}
    ${statBtn('active', stats.active, t('mgr.statActive'), stats.overdue ? t('mgr.overdueHint', { n: stats.overdue }) : '')}
    ${statBtn('hidden', stats.hidden, t('mgr.statHidden'), stats.buried ? t('mgr.containsBuried', { n: stats.buried }) : '')}
    ${statBtn('done', stats.done, t('mgr.statDone'), stats.retention === null ? '' : t('mgr.retentionShort', { pct: stats.retention }), 'is-ok')}
    ${statBtn('missing', stats.missing, t('mgr.statMissing'), stats.missing ? t('mgr.readOnly') : '')}
    <div class="bzrv-mgr-load">
      <div class="bzrv-mgr-load-lbl"><span>${t('mgr.load7')}</span><b>${t('mgr.loadCount', { n: stats.load7 })}</b><span>${t('mgr.loadToday', { n: stats.today })}</span></div>
      <div class="bzrv-mgr-loadbar">
        <i class="is-overdue" style="width:${totalPct(stats.segments[0])}%"></i>
        <i class="is-today" style="width:${totalPct(stats.segments[1])}%"></i>
        <i class="is-soon" style="width:${totalPct(stats.segments[2])}%"></i>
        <i class="is-later" style="width:${totalPct(stats.segments[3])}%"></i>
      </div>
    </div>
  </div>`;

  const chips: string[] = [];
  if (String(f.query ?? '').trim()) chips.push(`<button class="bzrv-mgr-chip" data-mgr-chip="query">${t('mgr.chipQuery', { q: String(f.query) })}<span>×</span></button>`);
  if (f.kind && f.kind !== 'all') chips.push(`<button class="bzrv-mgr-chip" data-mgr-chip="kind">${f.kind === 'card' ? t('filter.highlightsOnly') : t('filter.notesOnly')}<span>×</span></button>`);
  if (f.deck) chips.push(`<button class="bzrv-mgr-chip" data-mgr-chip="deck">${t('mgr.filterDeck')}：${esc(f.deck)}<span>×</span></button>`);
  if (f.tag) chips.push(`<button class="bzrv-mgr-chip" data-mgr-chip="tag">${t('mgr.filterTag')}：${esc(f.tag)}<span>×</span></button>`);
  if (f.status && f.status !== 'all') chips.push(`<button class="bzrv-mgr-chip" data-mgr-chip="status">${mgrStatusLabel(f.status)}<span>×</span></button>`);

  const sortLabel = sort === 'name' ? t('mgr.sortName') : sort === 'reviews' ? t('mgr.sortReviews') : t('mgr.sortDue');

  const toolbar = `<div class="bzrv-mgr-toolbar">
    <div class="bzrv-mgr-search">${iconSpan('search', 'bzrv-mgr-ic')}<input class="bzrv-input" data-fld="mgr-q" value="${esc(String(f.query ?? ''))}" placeholder="${t('mgr.search')}" />${String(f.query ?? '').trim() ? `<button class="bzrv-mgr-search-x" data-act="mgr-q-clear"><span class="bzrv-sr-only">${t('mgr.clearSearch')}</span><span aria-hidden="true">×</span></button>` : ''}</div>
    <button class="bzrv-mgr-tool${filterCount ? ' is-on' : ''}" data-act="mgr-filter">${iconSpan('list-filter', 'bzrv-mgr-ic')}<span>${t('mgr.toolFilter')}</span>${filterCount ? `<span class="bzrv-mgr-tool-cnt">${filterCount}</span>` : ''}</button>
    <button class="bzrv-mgr-sortwrap" type="button" data-act="mgr-sort" data-mgr-sort aria-expanded="false">${iconSpan('arrow-down-up', 'bzrv-mgr-ic')}<span class="bzrv-mgr-sort-k">${t('mgr.sortLabel')}</span><span class="bzrv-mgr-sort-val">${esc(sortLabel)}</span></button>
    <div class="bzrv-mgr-seg" role="group"><span class="bzrv-sr-only">${t('mgr.layoutLabel')}</span>
      <button class="bzrv-mgr-seg-btn${layout === 'category' ? ' is-on' : ''}" data-act="mgr-layout" data-layout="category" aria-pressed="${layout === 'category' ? 'true' : 'false'}">${iconSpan('list', 'bzrv-mgr-ic')}<span>${t('mgr.layoutCategory')}</span></button>
      <button class="bzrv-mgr-seg-btn${layout === 'cards' ? ' is-on' : ''}" data-act="mgr-layout" data-layout="cards" aria-pressed="${layout === 'cards' ? 'true' : 'false'}">${iconSpan('layout-grid', 'bzrv-mgr-ic')}<span>${t('mgr.layoutCards')}</span></button>
    </div>
    <span class="bzrv-mgr-sp"></span>
    <button class="bzrv-mgr-tool${bulk ? ' is-on' : ''}" data-act="mgr-bulk">${iconSpan('check-square', 'bzrv-mgr-ic')}<span>${t('mgr.toolBulk')}</span></button>
    <div class="bzrv-mgr-pop" data-mgr-pop hidden>
      <div class="bzrv-mgr-pop-head"><b>${t('mgr.toolFilter')}</b><span>${t('mgr.filterHint')}</span></div>
      <div class="bzrv-mgr-pop-grid">
        <div class="bzrv-mgr-pop-row"><label>${t('mgr.filterKind')}</label><select class="bzrv-input" data-mgr-pop-kind>${optsHtml(kindOpts(), String(f.kind ?? 'all'))}</select></div>
        <div class="bzrv-mgr-pop-row"><label>${t('mgr.filterStatus')}</label><select class="bzrv-input" data-mgr-pop-status>${optsHtml(mgrStatusOptsMgr(), String(f.status ?? 'all'))}</select></div>
        <div class="bzrv-mgr-pop-row"><label>${t('mgr.filterDeck')}</label><select class="bzrv-input" data-mgr-pop-deck>${deckOpts}</select></div>
        <div class="bzrv-mgr-pop-row"><label>${t('mgr.filterTag')}</label><select class="bzrv-input" data-mgr-pop-tag>${tagOpts}</select></div>
      </div>
      <div class="bzrv-mgr-pop-foot"><button class="bzrv-btn bzrv-btn--ghost" data-act="mgr-filter-clear">${t('mgr.clearAll')}</button><span class="bzrv-mgr-sp"></span><button class="bzrv-btn bzrv-btn--primary" data-act="mgr-filter-close">${t('mgr.done')}</button></div>
    </div>
  </div>`;

  const chipRow = chips.length
    ? `<div class="bzrv-mgr-chiprow">${chips.join('')}${shown.length ? `<button class="bzrv-mgr-fclear" data-act="mgr-filter-clear">${t('mgr.clearFilter')}</button>` : ''}<span class="bzrv-mgr-sp"></span>${shown.length ? `<span class="bzrv-mgr-result">${t('mgr.resultCount', { n: shown.length })}</span>` : ''}</div>`
    : '';

  const empty = !items.length
    ? `<div class="bzrv-mgr-empty">${t('mgr.empty')}</div><div class="bzrv-btn-row bzrv-btn-row--center"><button class="bzrv-btn bzrv-btn--primary" data-act="mgr-go-add">${t('mgr.goAdd')}</button></div>`
    : !shown.length
      ? `<div class="bzrv-mgr-empty">${t('mgr.emptyFilter')}</div><div class="bzrv-btn-row bzrv-btn-row--center"><button class="bzrv-btn bzrv-btn--ghost" data-act="mgr-filter-clear">${t('mgr.clearFilter')}</button></div>`
      : '';

  let list = '';
  let visibleTotal = 0;
  let rendered = 0;
  if (!empty) {
    const limit = ctx.renderFirst ?? Number.POSITIVE_INFINITY;
    if (layout === 'cards') {
      const ordered = mgrSortItems(shown, sort);
      const batch = Number.isFinite(limit) ? ordered.slice(0, Math.max(0, limit)) : ordered;
      visibleTotal = ordered.length;
      rendered = batch.length;
      list = `<div class="bzrv-mgr-cards">${managerCardsHtml(batch, { now, selected })}</div>`;
    } else {
      const groups = new Map<string, ReviewItem[]>();
      for (const it of shown) {
        const d = deckOf(it) || t('deck.ungrouped');
        const arr = groups.get(d) ?? [];
        arr.push(it);
        groups.set(d, arr);
      }
      const orderedDecks = [...groups.keys()].sort((a, b) => a.localeCompare(b, localeTag()));
      const allOpen = expanded ? orderedDecks.every((d) => expanded.has(d)) : true;
      const sectionHead = `<div class="bzrv-mgr-section-head"><h4>${t('mgr.byCategory')}</h4><span>${t('mgr.deckCount', { n: orderedDecks.length })}</span><span class="bzrv-mgr-sp"></span>${orderedDecks.length > 1 ? `<button class="bzrv-mgr-expandall" data-act="mgr-expand-all" data-expanded="${allOpen ? '1' : '0'}">${allOpen ? t('mgr.collapseAll') : t('mgr.expandAll')}</button>` : ''}</div>`;
      let budget = Number.isFinite(limit) ? Math.max(0, limit) : Number.POSITIVE_INFINITY;
      const groupHtml = orderedDecks
        .map((deck) => {
          const rows = mgrSortItems(groups.get(deck)!, sort);
          const isExpanded = expanded ? expanded.has(deck) : true;
          if (!isExpanded) return mgrGroupHtml(deck, rows, false, now, undefined, selected, bulk);
          const showRows = Number.isFinite(budget) ? rows.slice(0, budget) : rows;
          if (!showRows.length) return '';
          budget -= showRows.length;
          rendered += showRows.length;
          visibleTotal += rows.length;
          return mgrGroupHtml(deck, rows, true, now, showRows, selected, bulk);
        })
        .join('');
      list = `${sectionHead}<div class="bzrv-mgr-groups">${groupHtml}</div>`;
    }
  }
  const more = !empty && visibleTotal > rendered ? '<div class="bzrv-auto-sentinel" data-mgr-sentinel></div>' : '';

  const bulkbar = bulk
    ? `<div class="bzrv-mgr-bulkbar"><b>${t('mgr.selectedCount', { n: selected.length })}</b><button class="bzrv-mgr-bbtn" data-act="mgr-bulk-postpone">${t('mgr.batchPostpone')}</button><button class="bzrv-mgr-bbtn" data-act="mgr-bulk-tag">${t('mgr.batchTag')}</button><button class="bzrv-mgr-bbtn" data-act="mgr-bulk-suspend">${t('mgr.batchSuspend')}</button><button class="bzrv-mgr-bbtn is-danger" data-act="mgr-bulk-remove">${t('mgr.batchRemove')}</button><button class="bzrv-mgr-bclose" data-act="mgr-bulk-exit"><span class="bzrv-sr-only">${t('mgr.exitBulk')}</span><span aria-hidden="true">×</span></button></div>`
    : '';

  return `<div class="bzrv-mgr-view${bulk ? ' is-bulk' : ''}${layout === 'cards' ? ' is-cards' : ''}" data-mgr-root>
    <div class="bzrv-mgr-title-row"><h3>${t('nav.manager')}</h3><span class="bzrv-mgr-total">${t('mgr.totalLine', { total: stats.total, overdue: stats.overdue })}</span><span class="bzrv-mgr-sp"></span></div>
    ${statRow}
    ${toolbar}
    ${chipRow}
    ${list || empty}${more}
    ${empty ? '' : `<div class="bzrv-mgr-foot"><span>${t('mgr.footLine', { total: stats.total, shown: shown.length })}</span></div>`}
    ${bulkbar}
  </div>`;
}

/** 分类布局里的单个牌组：收起时是一条可扫读的摘要卡，展开后接行列表。 */
function mgrGroupHtml(
  deck: string,
  rows: readonly ReviewItem[],
  isExpanded: boolean,
  now: number,
  showRows?: readonly ReviewItem[],
  selected?: readonly string[],
  bulk = false,
): string {
  const gs = managerStatsOf(rows, now);
  const total = Math.max(1, gs.segments[0] + gs.segments[1] + gs.segments[2] + gs.segments[3]);
  const pct = (n: number): number => Math.round((n / total) * 100);
  /* 体检 P25：占比条从名字那一行挪到下面这行——桌面两列布局里，84px 的条
     加右册计数把牌组名挤到只剩几个字（「大气现象…」），同名前缀的牌组分不清。
     名字行只留标题，下面这行本来就允许换行，条跟着计数一起排。 */
  const bar = `<span class="bzrv-mgr-grp-bar"><i class="is-overdue" style="width:${pct(gs.segments[0])}%"></i><i class="is-today" style="width:${pct(gs.segments[1])}%"></i></span>`;
  const sub = [
    t('mgr.groupCount', { n: rows.length }),
    gs.overdue ? `<span class="is-danger">${t('mgr.overdueHint', { n: gs.overdue })}</span>` : '',
    gs.today ? `<span class="is-today">${t('mgr.loadToday', { n: gs.today })}</span>` : '',
    bar,
  ].filter(Boolean).join('');
  const chosen = new Set(selected ?? []);
  const picked = rows.filter((r) => chosen.has(r.filePath)).length;
  const allSel = rows.length > 0 && picked === rows.length;
  const someSel = picked > 0 && !allSel;
  /* 2026-12-05：整组勾选位原来绝对定位在整段 section 的 50% 高处——展开后 section
     含「头 + 行」，勾选位就漂到头行和首行之间。这里加 .bzrv-mgr-grp-top 只包住
     头行，勾选位按头行居中，才和行首勾选位在同一水平线上。 */
  const groupCk = bulk
    ? `<button class="bzrv-mgr-ck bzrv-mgr-grp-ck${allSel ? ' is-on' : ''}${someSel ? ' is-mix' : ''}" type="button" role="checkbox" aria-checked="${allSel ? 'true' : someSel ? 'mixed' : 'false'}" data-mgr-group-check="${esc(deck)}"><span class="bzrv-sr-only">${allSel ? t('mgr.unselectDeck', { deck }) : t('mgr.selectDeck', { deck })}</span>${iconSpan('check', 'bzrv-mgr-ic')}</button>`
    : '';
  return `<section class="bzrv-mgr-grp${isExpanded ? ' is-open' : ' is-collapsed'}${bulk ? ' is-bulk' : ''}" data-group="${esc(deck)}">
    <div class="bzrv-mgr-grp-top">
      ${groupCk}
      <button class="bzrv-mgr-grp-head" data-act="mgr-group-toggle" aria-expanded="${isExpanded ? 'true' : 'false'}">
        <span class="bzrv-mgr-grp-icon">${iconSpan('folder-open', 'bzrv-mgr-ic')}</span>
        <span class="bzrv-mgr-grp-main"><span class="bzrv-mgr-grp-name"><b>${esc(deck)}</b></span><span class="bzrv-mgr-grp-sub">${sub}</span></span>
        <span class="bzrv-mgr-grp-right"><span class="bzrv-mgr-grp-num"><b>${gs.active}</b><span>${t('mgr.statActive')}</span></span><span class="bzrv-mgr-grp-chev">${iconSpan('chevron-down', 'bzrv-mgr-ic')}</span></span>
      </button>
    </div>
    ${isExpanded ? `<div class="bzrv-mgr-grp-rows">${managerRowsHtml(showRows ?? rows, { now, selected: selected ?? [] })}</div>` : ''}
  </section>`;
}

// ==================== 已移出（回收站）页 ====================

/** 删除时间的人话（刚删的别写「0 天前删除」） */
export function deletedLabel(at: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - at);
  const days = Math.floor(diff / 86400000);
  if (days > 0) return t('mgr.deletedDays', { n: days });
  const hours = Math.floor(diff / 3600000);
  if (hours > 0) return t('mgr.deletedHours', { n: hours });
  return t('mgr.deletedJustNow');
}

/** 条目出处那一行：划线卡写「书名 · 章节」，笔记写所在文件夹 */
function trashSrcOf(e: TrashEntry): string {
  const card = e.item.card;
  if (card) {
    return [card.bookTitle, card.chapterTitle].map((s) => String(s ?? '').trim()).filter(Boolean).join(' · ') || t('trash.highlightCard');
  }
  const path = String(e.item.filePath ?? e.key);
  const cut = path.lastIndexOf('/');
  return cut > 0 ? path.slice(0, cut) : t('trash.root');
}

/** 卡片原文摘要：只给划线卡，太长就截断（恢复前足够认出是哪条） */
function trashQuoteOf(e: TrashEntry): string {
  const text = String(e.item.card?.text ?? '').trim();
  if (!text) return '';
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

/**
 * 「已移出」内置页（2026-11-19）：移出计划的条目在这里捞回来。
 *
 * 形制对齐 bz-reader 的「笔记」页——左侧一条强调色竖线、引文、出处行、右下动作，
 * 页面本身不写大标题（位置由页签与这颗入口说明），顶部只留一条期限说明。
 * 逐条恢复为主：来这里的用户通常只想捞回刚才误删的那一条；「全部恢复 / 清空」放右上。
 */
export function trashPageHtml(entries: readonly TrashEntry[], ctx: { now?: number } = {}): string {
  const now = ctx.now ?? Date.now();
  const note = `<div class="bzrv-trash-note">
      <span class="bzrv-trash-note-txt">${t('trash.keepNote', { days: TRASH_TTL_DAYS, limit: TRASH_LIMIT })}</span>
      <span class="bzrv-trash-sp"></span>
      ${
        entries.length
          ? `<button class="bzrv-btn bzrv-btn--ghost" data-act="trash-restore-all">${t('trash.restoreAll')}</button>
             <button class="bzrv-btn bzrv-btn--ghost" data-act="trash-clear">${t('trash.clear')}</button>`
          : ''
      }
    </div>`;
  const rows = entries.length
    ? `<div class="bzrv-trash-list">${entries
        .map((e) => {
          const quote = trashQuoteOf(e);
          const left = Math.max(0, Math.ceil((e.at + TRASH_TTL_DAYS * 86400000 - now) / 86400000));
          return `<article class="bzrv-trash-card" data-trash-key="${esc(e.key)}">
        <div class="bzrv-trash-card-top">
          <span class="bzrv-trash-card-title">${esc(e.title)}</span>
          <span class="bzrv-trash-tag">${e.kind === 'card' ? t('tag.kind.highlight') : t('tag.kind.note')}</span>
        </div>
        ${quote ? `<p class="bzrv-trash-card-quote">「${esc(quote)}」</p>` : ''}
        <div class="bzrv-trash-card-foot">
          <span class="bzrv-trash-src">${esc(trashSrcOf(e))}</span>
          <span class="bzrv-trash-when">${deletedLabel(e.at, now)} · ${t('trash.leftDays', { n: left })}</span>
          <span class="bzrv-trash-sp"></span>
          <button class="bzrv-btn bzrv-btn--ghost" data-restore="${esc(e.key)}">${t('trash.restore')}</button>
        </div>
      </article>`;
        })
        .join('')}</div>`
    : `<div class="bzrv-trash-empty-host" data-empty-host></div>`;
  return `<div class="bzrv-trash-view">${note}${rows}</div>`;
}

// ==================== 整窗冲刺视图 ====================

/** 冲刺模式 → 头行副标题（呈报#57/R5；规格文案取 sprint.ts 头注释：
 *  开始本轮 / 待重做 / 单条复习。与 SprintMode 字面量对齐，本地定义防 render→sprint 环） */
export function sprintModeLabel(mode: 'round' | 'single' | 'redo'): string {
  return mode === 'round' ? t('panel.startRound') : mode === 'redo' ? t('tag.redo') : t('panel.singleReview');
}

/** 冲刺头行（mode 缺省 = 无副标题，兼容旧契约） */
export function sprintHeadHtml(mode?: 'round' | 'single' | 'redo'): string {
  const sub = mode ? `<div class="bzrv-sprint-sub">${sprintModeLabel(mode)}</div>` : '';
  return `
      <div class="bzrv-sprint-head">
        <div class="t">
          <div class="bzrv-sprint-title">${t('sprint.title')}</div>
          ${sub}
        </div>
        <div class="tools">
          <button class="bzrv-icon-btn" data-action="skip"><span class="bzrv-sr-only">${t('sprint.skipSr')}</span>${iconSpan('skip-forward', 'bzrv-sprint-ic')}</button>
          <button class="bzrv-icon-btn" data-action="quit"><span class="bzrv-sr-only">${t('sprint.quitSr')}</span>${iconSpan('x', 'bzrv-sprint-ic')}</button>
        </div>
      </div>`;
}

export function sprintLoadingHtml(): string {
  return `<div class="bzrv-sprint-loading"><span class="bzrv-q-spinner"></span>${t('sprint.loading')}</div>`;
}

/** 选项列（answered 后标对错；sel = 已选索引数组） */
function sprintOptsHtml(
  q: QuestionLike,
  answered: boolean,
  sel: number[]
): string {
  return q.options
    .map((opt, i) => {
      const isSel = sel.includes(i);
      let extra = '';
      if (answered) {
        if (q.correctIndices.includes(i)) extra = ' is-correct';
        else if (isSel) extra = ' is-wrong';
      } else if (isSel) extra = ' is-sel';
      const m = answered && q.correctIndices.includes(i)
        ? markHtml('ok')
        : answered && isSel && !q.correctIndices.includes(i)
          ? markHtml('bad')
          : '';
      return `
          <div class="bzrv-sprint-opt${extra}${answered ? ' is-disabled' : ''}" data-i="${i}" role="button" tabindex="${answered ? '-1' : '0'}" aria-disabled="${answered ? 'true' : 'false'}">
            <span class="k">${String.fromCharCode(65 + i)}</span>
            <span class="t">${esc(opt)}</span>
            <span class="m">${m}</span>
          </div>`;
    })
    .join('');
}

/** 题卡视图（entry 进度 + 当前题 + 作答态；qfoot 提交/下一题/结束并结算按态组装） */
export function sprintQuestionHtml(
  entry: { questions: QuestionLike[]; doneCount: number },
  question: QuestionLike,
  st: { answered: boolean; sel: number[]; lastCorrect: boolean; remaining: number }
): string {
  const single = question.correctIndices.length === 1;
  const total = entry.questions.length;
  const done = entry.doneCount;
  const optsHtml = sprintOptsHtml(question, st.answered, st.sel);

  const needSubmit = !single && !st.answered;
  /* 解析：答对答错都显示（与做题练习同一口径——答对也该知道自己为什么对）。
     存量题没有 explain 字段时静默不显示，零迁移。 */
  const hasExplain = !!(question.explain && String(question.explain).trim());
  // 答完这一题要不要停住等人读：答错要停（看解析），答对但有解析也要停
  const hold = st.answered && (!st.lastCorrect || hasExplain);
  const nextBtn =
    hold && st.remaining
      ? `<button class="bzrv-btn bzrv-btn--primary" data-action="next">${t('sprint.next')}</button>`
      : hold && !st.remaining
        ? `<button class="bzrv-btn bzrv-btn--primary" data-action="note">${iconSpan('flag', 'bzrv-sprint-ic')} ${t('sprint.finish')}</button>`
        : '';
  const submit = needSubmit ? `<button class="bzrv-btn bzrv-btn--primary bzrv-sprint-submit" data-action="submit">${t('sprint.submit')}</button>` : '';
  const explain = st.answered && hasExplain
    ? `<div class="bzrv-sprint-explain">${esc(question.explain ?? '')}</div>`
    : '';

  return `
      <div class="bzrv-sprint-qtop">
        <span class="bzrv-sprint-progress">${Math.min(done + 1, total)}/${total}</span>
      </div>
      <div class="bzrv-sprint-qcard">
        <div class="bzrv-sprint-qtype">${single ? t('sprint.single') : t('sprint.multi')}</div>
        <div class="bzrv-sprint-qtext">${esc(question.question)}</div>
        <div class="bzrv-sprint-opts">${optsHtml}</div>
        ${explain}
        ${submit}
        ${nextBtn ? `<div class="bzrv-sprint-qfoot">${nextBtn}</div>` : ''}
      </div>`;
}

/** 右栏「本轮队列」 */
export function sprintAsideHtml(entries: Array<{ name: string; state: string }>): string {
  const rows = entries
    .map((e) => {
      const name = esc(e.name);
      if (e.state === 'passed') return `<div class="bzrv-sq-item passed"><span class="nm"><s>${name}</s></span></div>`;
      if (e.state === 'failed') return `<div class="bzrv-sq-item failed"><span class="nm">${name}</span></div>`;
      if (e.state === 'doing') return `<div class="bzrv-sq-item doing"><span class="nm">${name}</span></div>`;
      return `<div class="bzrv-sq-item"><span class="nm">${name}</span></div>`;
    })
    .join('');
  return `
      <div class="bzrv-sq-head"><b>${t('sprint.queueHead')}</b></div>
      <div class="bzrv-sq-list">${rows || emptyHtmlStr('inbox', t('sprint.queueDone'))}</div>`;
}

/** 冲刺主体壳（左内容 + 右本轮队列） */
export function sprintBodyHtml(mainHtml: string, entries: Array<{ name: string; state: string }>): string {
  return `
      <div class="bzrv-sprint-body">
        <div class="bzrv-sprint-main">${mainHtml}</div>
        <aside class="bzrv-sprint-queue">${sprintAsideHtml(entries)}</aside>
      </div>`;
}

/** 结果卡（U7：仅通过态可达——未通过路径 finishNote 直接 finish('fail') 中断会话、
 *  由 onFailed 打开原文，从不进结果卡；原「复习此笔记 · 打开原文」失败分支 markup 为
 *  不可达死代码且文案失实，已删。ratingLine = 「简单 · 下次 12 天后」等由调用方拼） */
export function sprintResultHtml(p: {
  name: string;
  acc: number;
  wrong: number;
  ratingLine: string;
  nextLabel: string;
  showEnd: boolean;
}): string {
  const total = p.acc + p.wrong;
  return `<div class="bzrv-result">
        <div class="bzrv-result-ic">${markHtml('ok', 'lg')}</div>
        <div class="bzrv-result-name">${esc(p.name)}</div>
        <div class="bzrv-result-score">${p.acc}<span class="sl">/${total}</span></div>
        <span class="bzrv-result-rating pass">${p.ratingLine}</span>
        <button class="bzrv-btn bzrv-btn--primary bzrv-btn--block" data-action="next">${p.nextLabel}</button>
        ${p.showEnd ? `<button class="bzrv-btn bzrv-btn--ghost bzrv-btn--block" data-action="end">${t('sprint.end')}</button>` : ''}
      </div>`;
}

/** 结算屏。一篇都没做成时别摆三个 0——那看着像「白做了一轮」。 */
export function sprintSummaryHtml(p: { total: number; passed: number; failed: number; streak: number }): string {
  const none = p.total === 0;
  return `
      <div class="bzrv-summary">
        <div class="bzrv-summary-title">${none ? t('sprint.noQuiz') : t('sprint.done')}</div>
        ${
          none
            ? `<div class="bzrv-summary-stats"><div class="st"><b>0</b><span>${t('sprint.zeroStats')}</span></div><div class="bzrv-summary-hint">${t('sprint.aiHint')}</div></div>`
            : `<div class="bzrv-summary-stats">
          <div class="st"><b>${p.total}</b><span>${t('sprint.passTotal')}</span></div>
          <div class="st"><b>${p.passed}</b><span>${t('sprint.passed')}</span></div>
          <div class="st ${p.failed ? 'warn' : ''}"><b>${p.failed}</b><span>${t('sprint.failed')}</span></div>
        </div>`
        }
        ${p.streak > 0 ? `<div class="bzrv-summary-streak">${t('sprint.streak', { n: p.streak })}</div>` : ''}
        <button class="bzrv-btn bzrv-btn--primary bzrv-btn--block" data-action="done">${t('sprint.backToReview')}</button>
      </div>`;
}

// ==================== 做题练习独立面板（issue 362；壳见 quiz-panel.ts） ====================

/** 做题练习设置视图上下文（scope=all 整库 / folder 按文件夹 / note 单篇；batch≤0 = 不限） */
export interface QuizPracticeSetupCtx {
  scope: 'all' | 'folder' | 'note';
  batch: number;
  /** folder 范围已选目录（'' = 库根目录） */
  folders: string[];
  /** note 范围已选笔记路径 */
  notePath: string;
  /** 范围内现有题数（null = 统计中/未统计，meta 行占位） */
  bankCount: number | null;
  /** AI 是否已配好（体检 P20：空题库分「没配 AI」和「配了但还没出题」两种文案；
   *  缺省/undefined 时按没配处理，与旧文案一致） */
  aiReady?: boolean;
}

/** 出题范围段选与题量段选的档位（markup 单源；quiz-panel.ts 经 data-* 委托绑定）。
 *  每次渲染现取 t()：模块级常量会把语言冻在加载那一刻。 */
function quizScopeOpts(): Array<{ v: 'all' | 'folder' | 'note'; label: string }> {
  return [
    { v: 'all', label: t('quiz.scope.all') },
    { v: 'folder', label: t('quiz.scope.folder') },
    { v: 'note', label: t('quiz.scope.note') },
  ];
}
function quizBatchOpts(): Array<{ v: number; label: string }> {
  return [
    { v: 10, label: t('quiz.batchN', { n: 10 }) },
    { v: 20, label: t('quiz.batchN', { n: 20 }) },
    { v: 30, label: t('quiz.batchN', { n: 30 }) },
    { v: 0, label: t('quiz.unlimited') },
  ];
}

/** 做题练习设置视图（头行 + 范围段选 + 范围详情行 + 题量段选 + 题库 meta + 开始钮） */
export function quizPracticeSetupHtml(ctx: QuizPracticeSetupCtx): string {
  const scopeSeg = quizScopeOpts().map(
    (o) =>
      `<button type="button" class="bzrv-segmented-btn${o.v === ctx.scope ? ' is-on' : ''}" data-scope="${o.v}" role="radio" aria-checked="${o.v === ctx.scope}">${o.label}</button>`
  ).join('');
  const batchSeg = quizBatchOpts().map(
    (o) =>
      `<button type="button" class="bzrv-segmented-btn${o.v === ctx.batch ? ' is-on' : ''}" data-batch="${o.v}" role="radio" aria-checked="${o.v === ctx.batch}">${o.label}</button>`
  ).join('');
  let detail: string;
  if (ctx.scope === 'all') {
    detail = `<div class="bzrv-qp-detail">${t('quiz.scopeHint')}</div>`;
  } else if (ctx.scope === 'folder') {
    // 监听文件夹名单（review-deep 一致#12）：正典应走 uiSetlist({variant:'chips', removeLabel, onRemove})，
    // 但本文件是 render 纯层——组件库 barrel 会拖入 obsidian（纯度约定白名单外），
    // 故保留手搓胶囊 markup 仅把移除钮文本 ✕ 收编 lucide 占位（同文件 iconSpan() 先例 +
    // 渲染后 mountIcons 兑现）；data-rm-folder 即 onRemove 的 key 通道，行为层接线不变。
    const chips = ctx.folders.length
      ? ctx.folders
          .map((f) => {
            const label = f === '' ? t('quiz.rootDir') : f;
            return `<span class="bzrv-qp-chip"><span class="bzrv-qp-chip-name">${esc(label)}</span><button type="button" class="bzrv-qp-chip-x" data-rm-folder="${esc(f)}"><span class="bzrv-sr-only">${t('quiz.removeFolder', { label: esc(label) })}</span>${iconSpan('x', 'bzrv-q-ic')}</button></span>`;
          })
          .join('')
      : `<span class="bzrv-qp-detail">${t('quiz.noFolders')}</span>`;
    detail = `<div class="bzrv-qp-folder-row"><div class="bzrv-qp-chips">${chips}</div><button type="button" class="bzrv-btn bzrv-btn--ghost" data-act="pick-folders">${ctx.folders.length ? t('quiz.changeFolders') : t('quiz.pickFolders')}</button></div>`;
  } else {
    detail = `<div class="bzrv-qp-note-field"><input type="text" class="bzrv-input bz-qp-note-input" data-role="note-input" placeholder="${t('quiz.notePlaceholder')}" value="${esc(ctx.notePath)}"></div>`;
  }
  // 题库 meta（体验修复）：范围未就绪时给引导文案（原先显示「还没有题目」
  // 与上方「还没选文件夹」矛盾）；null = 统计中/未统计，meta 行占位空。
  // U11：note 单篇空路径补同款引导（对齐 folder 空名单先例）
  const meta =
    ctx.scope === 'folder' && !ctx.folders.length
      ? t('quiz.pickFolderFirst')
      : ctx.scope === 'note' && !ctx.notePath
        ? t('quiz.pickNoteFirst')
        : ctx.bankCount === null
          ? ''
          : ctx.bankCount > 0
            ? t('quiz.bankCount', { n: ctx.bankCount })
            : ctx.aiReady
              ? t('quiz.bankEmptyReady')
              : t('quiz.bankEmpty');
  return `
    <div class="bzrv-qp-view">
      <div class="bzrv-panel-head">
        <div class="bzrv-panel-brand">${iconSpan('graduation-cap', 'bzrv-ic--sm')}</div>
        <div class="bzrv-panel-title">${t('quiz.title')}</div>
        <div class="bzrv-panel-head-pipe"></div>
        <div class="bzrv-panel-head-sub">${t('quiz.subtitle')}</div>
        <span class="bzrv-panel-head-sp"></span>
        <div class="bzrv-panel-head-btns">
          <button class="bzrv-icon-btn" data-act="close"><span class="bzrv-sr-only">${t('common.close')}</span>${iconSpan('x', 'bzrv-q-ic')}</button>
        </div>
      </div>
      <div class="bzrv-qp-body">
        <div class="bzrv-qp-sec">
          <div class="bzrv-qp-sec-label">${t('quiz.scope')}</div>
          <div class="bzrv-segmented" role="radiogroup"><span class="bzrv-sr-only">${t('quiz.scope')}</span>${scopeSeg}</div>
          <div class="bzrv-qp-detail-wrap">${detail}</div>
        </div>
        <div class="bzrv-qp-sec">
          <div class="bzrv-qp-sec-label">${t('quiz.batch')}</div>
          <div class="bzrv-segmented" role="radiogroup"><span class="bzrv-sr-only">${t('quiz.batch')}</span>${batchSeg}</div>
        </div>
        <div class="bzrv-qp-meta" data-role="bank-meta">${meta}</div>
        <button class="bzrv-btn bzrv-btn--primary bzrv-qp-start" data-act="start">${t('quiz.start')}</button>
        <div class="bzrv-qp-foot">${t('quiz.foot')}</div>
      </div>
    </div>`;
}

/** 做题练习成绩小结（对/错/跳过 + 正确率 + 再来一轮；跳过 = 备题数 − 已答数）。
 *  体验修复：小字交代错题去向（「答错的题留在题库，下轮再见」）；中途放弃（答对+答错=0）
 *  不弹「正确率 0%」像考砸，改「本轮未答题已保留」。 */
export function quizPracticeSummaryHtml(r: { correct: number; wrong: number; skipped: number; accuracy: number }): string {
  const answered = r.correct + r.wrong;
  return `
    <div class="bzrv-summary">
      <div class="bzrv-summary-title">${t('quiz.summaryTitle')}</div>
      <div class="bzrv-summary-stats">
        <div class="st"><b>${r.correct}</b><span>${t('quiz.correct')}</span></div>
        <div class="st ${r.wrong ? 'warn' : ''}"><b>${r.wrong}</b><span>${t('quiz.wrong')}</span></div>
        <div class="st"><b>${r.skipped}</b><span>${t('quiz.skipped')}</span></div>
      </div>
      ${answered > 0 ? `<div class="bzrv-qp-acc">${t('quiz.accuracy', { p: r.accuracy })}</div>` : `<div class="bzrv-qp-acc">${t('quiz.unansweredKept')}</div>`}
      <button class="bzrv-btn bzrv-btn--primary bzrv-btn--block" data-act="again">${t('quiz.again')}</button>
      <button class="bzrv-btn bzrv-btn--ghost bzrv-btn--block" data-act="finish">${t('quiz.finish')}</button>
      <div class="bzrv-qp-foot">${t('quiz.summaryFoot')}</div>
    </div>`;
}

// ==================== 悬浮迷你评级条 ====================

/** 悬浮迷你评级条（item 4，普通复习路径）。评级名单源 `i18n.ratingName`（与冲刺结果卡/统计同一口径） */
export function reviewBarHtml(p: { name: string; index: number; total: number; remaining?: number; keys?: string }): string {
  const keys = ratingKeys(p.keys);
  const btns = ['again', 'hard', 'good', 'easy']
    .map(
      (r) =>
        `<button class="bzrv-review-bar-btn bzrv-touch-target--sm is-${r}" data-rating="${r}"><span class="bzrv-sr-only">${t('bar.shortcut', { key: esc(keys[r as 'again']) })}</span>${ratingName(r)}</button>`
    )
    .join('');
  /* 剩余条数与粗估耗时：连着复习时用户最想知道「还要坐多久」，
     给个量级就够，不承诺精确到秒。 */
  const left = p.remaining ?? 0;
  const extra = left > 0 ? `<i>${t('bar.left', { n: left, eta: etaTextOf(left) })}</i>` : '';
  return `
    <span class="bzrv-review-bar-info">${esc(stripTitleMarks(p.name))}<i>(${p.index}/${p.total})</i>${extra}</span>
    <span class="bzrv-review-bar-act">${btns}
      <button class="bzrv-review-bar-btn bzrv-touch-target--sm is-skip" data-rating="skip"><span class="bzrv-sr-only">${t('bar.skipSr')}</span>${t('bar.skip')}</button>
      <button class="bzrv-review-bar-btn bzrv-touch-target--sm is-pause" data-rating="pause"><span class="bzrv-sr-only">${t('bar.pauseSr')}</span>${t('bar.pause')}</button>
    </span>`;
}
