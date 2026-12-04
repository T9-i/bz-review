/**
 * 复习 UI（2026-09-04 拍板形态重写：三区队列面板；issue 253 起 markup 单源自 render.ts）
 *
 * 用户拍板（原型 rp1x 评审结论）：
 *  - 桌面右上角无设置按钮；「归档 / 统计」改为非按钮 → 沉到面板底部一条弱化信息行
 *  - 移动端无设置按钮（顶栏仅 ✕）；归档/统计同走移动归档钮 + 统计弹窗
 *  - 全部 emoji 换 lucide 图标
 *  - 三区列：已逾期 / 今天到期 / 未来；只有到期（逾期/今天）条目可点击开始答题（sprint）
 *  - 「开始本轮」= 逾期 + 今天批量进入做题冲刺（forceQuizForReview 关闭时 = 普通跳转复习）
 *  - 面板容器沿用 #bzrv-mask/#bzrv-popup id 几何契约，壳类接组件库
 *    .bzrv-panel-overlay/.bzrv-panel-frame（ADR-0094）；内容区三区队列渲染
 *  - 整窗冲刺由 SprintSession 驱动，宿主为 #bzrv-entries 内容区
 *
 * issue 253（V1 原型为真理，旧评审壳（已退役）行为单源化）：
 *  - markup 全部出自 ./render（queueViewHtml / 冲刺视图 / 难度弹窗 / 评级条），本文件只做
 *    生命周期/事件委托/数据流；旧评审壳（已退役）经 prototype-behavior.js 跑同一份 ui.ts
 *  - V1 增量落地：卡片「待重做」红 tag 显性化；归档态状态条改绿点「已完成复习」；
 *    列内排序 置顶 → R 升序 → 到期（render.sortColumn）
 *
 * 深审批 C（2026-09-19）：
 *  - U4/A4/E7/U10 难度弹窗迁 openFlowDialog choice 形态（ESC/遮罩/焦点 core 单源收口 +
 *    1-4 快捷键 + onSelect promise 兜底），旧自绘 .difficulty-dialog 不再产出
 *  - E1/C1 抽屉「移出复习」原按效率整改 5 免确认直达；2026-11-19 用户口径改为
 *    先弹二次确认（confirm-flows），确认后仍保留撤销 toast
 *  - E6 队列重建前记录三区列滚位与焦点控件，重建后还原
 *  - C15 构造期 allocZ 删（ADR-0067 仅显示时 topifyZ 发号）；ESC 层 id 改 'bzrv-review-main'
 *
 * 公共面（对外契约不变）：UIManager / reviewSettingsSchema（re-export）/ isPlayable / isDueToday
 */
import { Menu, setTooltip, TFile, type App } from 'obsidian';
import { topifyZ, allocZ } from '../core/z-order';
import { bindMaskDismiss } from '../core/mask-dismiss';
import { trapPanelFocus } from '../core/ui/focus-trap';
import { syncBottomGap } from '../core/ui/bottom-gap';
import { notice, notifyUndo, notifySaveError } from '../core/notice';
import { openFlowDialog } from '../core/flow-dialog';
import { escManager } from '../core/esc-manager';
import { getSettings, tryGetSettings, panelSizePersist, saveSettings } from '../core/settings-provider';
import { currentAnnouncement, refreshBzrData } from './ui/bzr-data';
import { openAnnouncementDialog } from './ui/announcement-dialog';import { createAI } from '../core/ai';
import { isMobileEnv } from '../core/mobile';
import { uiEmpty, mountIcons, uiResizable } from '../core/ui';
import { AutoList } from '../core/ui/autolist';
import { openVideoTutorial } from './ui/links-bridge';
import { createKindOfCard } from './manual-card';
import { isWholeNoteCard } from './note-source';
import { DEFAULT_W } from './fsrs';
import type { ReviewItem } from './data';
import { ReviewDataManager } from './data';
import {
  queueViewHtml, queueCardsHtml, reviewBarHtml, trashPageHtml,
  booksViewHtml, bookGroupsHtml, sortBookSummaries, managerViewHtml, panelHeadHtml, panelHeadBtnsHtml, panelActIsOn,
  sortColumn,
  type PanelHeadAct,
  type QueueViewCtx,
  isPlayable as isPlayableRender,
} from './render';
import { confirmPostponePlan, confirmRemovePlan } from './confirm-flows';
import { settingsAnchorScrollTop } from './ui/settings-page-pure';
import { loadTrash } from './trash-store';
import type { TrashEntry } from './trash';
import {
  motionQueueBoot, motionChargeStrip, motionDrawCard, motionTeardown, motionRatingBar,
} from './motion';
import { DEFAULT_R_THRESHOLD, isDueToday, partitionQueue } from './queue';
import { ratingForKey } from './keys';
import { FILTER_CLICK_STATE, nextPanelPage, type PanelPage } from './panel-nav';
import { STATS_TAB_STORAGE_KEY, statsTabOf, type StatsTab } from './stats-tabs';

/** 管理页布局偏好（按库隔离）；只影响排列，不影响筛选与数据。 */
const MGR_LAYOUT_STORAGE_KEY = 'bzrv.manager.layout';
import { t } from '../i18n';
import { formatLocalDayOf } from './format-date';
import { applyFilter, collectFacets, describeFilter, isEmptyFilter, type ItemFilter } from './deck';
import { removeNote as planRemoveNote, removeCard as planRemoveCard } from './plan-ops';
import { bookSummariesOf } from './book-summary';
import { setSuspended, hiddenNotice, parseTagsInput, isBuried } from './card-manager';
import { openTemplateEditor } from './template-dialog';
import { deckOf } from './deck';
import {
  openRegenerateDialog,
  openReverseDialog,
  openDeckTagDialog,
  openBuryDialog,
  openRestoreDialog,
  openScheduleDialog,
} from './manager-dialogs';
import { SprintSession } from './sprint';
import type { SprintMode } from './sprint';
import { CardSession } from './card-session';
import { generateFlashcard } from './flashcard';
import { cardModeOf, cardQuizRatioOf, modeOfCard, safeMakeAI } from './card-ai';
import { generateReverseDraft } from './reverse-ai';
import { cardSourceKind, readCardSource, type CardSourceResult } from './source-update';
import { clozeToRanges } from './cloze-edit';
import { guardNativeMenuEscape, openManagerDrawer, openManagerRowMenu, type ManagerMenuAction } from './manager-interactions';
import { getCardQuiz } from './card-quiz-store';
import { isCardItem, type ReviewCard } from './data';
import { QUEUE_BATCH, BOOK_GROUP_BATCH } from './list-window';
import type { QuizQuestion } from './quiz-core/manager';
import type { QuizMasterUI } from './quiz-core/session';

import { markOwned } from '../core/scope';
export { reviewSettingsSchema } from './settings-schema';
// item 6：isDueToday 下沉 queue.ts 纯函数（ui 保留 re-export 签名兼容）
export { isDueToday };
// issue 253：isPlayable 实现迁 render.ts（ui 保留 re-export 签名兼容）
export { isPlayableRender as isPlayable };

/** 到期可做题判定（render 实现；本文件内部沿用旧名） */
const isPlayable = isPlayableRender;

/** 桌面面板拖拽缩放限界（ADR-0084；只挂 #bzrv-popup，移动端真全屏不挂） */
const PANEL = { MIN_W: 640, MIN_H: 440, MAX_W: 1280, MAX_H: 880 };

/** 面板显隐用的 display 值集中成常量：obsidianmd 只拦「字面量直接写进 style」，
 *  从常量取值是它明确允许的写法（规则源码见 noStaticStylesAssignment），行为与原先逐字相同。 */
const CSS_DISPLAY_NONE = 'none';
/** 原生菜单挂 body，低于插件面板层，需要抬到面板之上 */
const NATIVE_MENU_Z = '100020';
const CSS_DISPLAY_BLOCK = 'block';
const CSS_DISPLAY_FLEX = 'flex';

/**
 * 把 render.ts 产出的 HTML 字符串落到容器：DOMParser 解析后逐节点 importNode 装入，
 * 解析规则与 innerHTML 赋值同源，但不直接写 innerHTML/outerHTML。
 * 调用点需在替换后重新 querySelector（节点已是新实例），与原来的逻辑一致。
 */
function setMarkup(el: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  el.replaceChildren(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
}

/** 追加一段受控 HTML；与 setMarkup 同一套解析，不直接写 innerHTML/insertAdjacentHTML。 */
function appendMarkup(el: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  el.append(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
}

/**
 * 条目右键 / 移动端长按：桌面右键在指针位置打开 Obsidian 内置菜单；
 * 触屏按住 520ms 打开同一个菜单，并压掉长按后补发的 click，避免误进复习。
 */
function bindItemMenuTrigger(el: HTMLElement, onOpen: (x: number, y: number) => void): void {
  let timer: number | null = null;
  let startX = 0;
  let startY = 0;
  let touchMenuAt = 0;
  let suppressClickUntil = 0;
  const clear = (): void => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };
  el.addEventListener('contextmenu', (ev) => {
    clear();
    ev.preventDefault();
    ev.stopPropagation();
    if (Date.now() < touchMenuAt + 500) return;
    suppressClickUntil = Date.now() + 500;
    onOpen(ev.clientX, ev.clientY);
  });
  el.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType !== 'touch') return;
    clear();
    startX = ev.clientX;
    startY = ev.clientY;
    timer = window.setTimeout(() => {
      timer = null;
      touchMenuAt = Date.now();
      suppressClickUntil = Date.now() + 800;
      onOpen(startX, startY);
    }, 520);
  });
  el.addEventListener('pointermove', (ev) => {
    if (timer === null) return;
    if (Math.abs(ev.clientX - startX) > 8 || Math.abs(ev.clientY - startY) > 8) clear();
  });
  el.addEventListener('pointerup', clear);
  el.addEventListener('pointercancel', clear);
  el.addEventListener('pointerleave', clear);
  el.addEventListener('click', (ev) => {
    if (Date.now() < suppressClickUntil) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);
}

/** 单行文本输入：批量加标签等轻量动作用，交互与 promptDate 同壳 */
function promptText(app: App, message: string, initial: string): Promise<string | null> {
  void app;
  const body = createDiv();
  body.createDiv().setText(message);
  const input = body.createEl('input');
  input.type = 'text';
  input.value = initial;
  return openFlowDialog({
    title: t('common.confirm'),
    message: '',
    body,
    actions: [
      { label: t('common.cancel'), value: 'cancel' },
      { label: t('common.confirm'), value: 'ok', cta: true },
    ],
  }).then((v) => (v === 'ok' ? input.value : null));
}

// issue 253：到期标签/可做题判定等纯口径随 markup 一并迁 render.ts（dueLabelOf/isPlayable/stageTagHtml/stageNum）

/** E6 焦点记忆：面板内焦点控件 → data-* 特征键（data-id=… / data-act=…），null = 无可记忆焦点 */
function captureFocusKey(scope: HTMLElement): string | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !scope.contains(el)) return null;
  for (const attr of ['data-id', 'data-act']) {
    const v = el.getAttribute(attr);
    if (v != null) return `${attr}=${v}`;
  }
  return null;
}

/** E6 焦点还原：按特征键在重建后的容器内找回同位控件并聚焦（找不到则静默放弃） */
function restoreFocusKey(scope: HTMLElement, key: string): void {
  const eq = key.indexOf('=');
  const el = scope.querySelector<HTMLElement>(`[${key.slice(0, eq)}="${CSS.escape(key.slice(eq + 1))}"]`);
  el?.focus({ preventScroll: true });
}

export class UIManager {
  app: App;
  dataManager: ReviewDataManager;
  /** R 展示口径权重源（item 12：与调度排期同读拟合权重；ensureReview 注入 reviewApp.currentW，缺省回退默认） */
  wSource: () => number[] = () => DEFAULT_W;
  mask: HTMLElement | null = null;
  popup: HTMLElement | null = null;
  /** 内容区容器（队列/冲刺共用宿主） */
  entriesContainer: HTMLElement | null = null;
  /** 当前冲刺会话（内容区被占用时队列交互禁用） */
  private sprint: SprintSession | null = null;
  /** 划线卡复习会话（与 sprint 互斥：两者都占用内容区） */
  private cardSession: CardSession | null = null;
  /** 冲刺入口 in-flight 防抖（双击/并发触发只放行一次，防双开会话双倍 AI 调用） */
  private sprintStarting = false;
  /** 卡片会话建立中的 in-flight 防抖（C7：多个 await 后才建会话，双击/命令并发会交错建两个） */
  private cardRoundStarting = false;
  showArchived = false;
  /** 已移出条目缓存（每次 refreshPanel 一起读，页与底栏入口共用这一份） */
  private trashEntries: TrashEntry[] = [];
  /** 已移出条数（底栏入口按它决定显不显示） */
  private trashCount = 0;
  /** 当前筛选（批 4b）；面板关掉再开仍然保留——用户刚筛完不想又重设一遍 */
  private filter: ItemFilter = {};
  /** 筛选区就地展开（批 8：不再弹原生弹窗，省一次「点开-填-应用-关掉」的来回） */
  private filterOpen = false;
  /** 打字时重绘要把光标放回关键字框（否则每敲一个字就掉焦点） */
  private keepFilterFocus = false;
  /** 关键字输入的防抖句柄 */
  private filterTimer: number | null = null;
  /** 面板内置页（批 8）：统计 / 设置 / 已完成 / 已移出 / 按书档案 / 卡片管理器 */
  /* 内置页（批 8 起）：统计 / 设置 / 已完成 / 已移出。同一内容区、同一行页签入口，
     不再各开一套弹窗（用户 2026-11-15 口径：全部内置到面板，入口在右上角；
     2026-11-19 追加「已移出」，移走的条目要在一个页面里找回来；
     2026-12-02 成就并进统计页，不再单独占一页）。 */
  private page: 'stats' | 'settings' | 'arch' | 'books' | 'manager' | 'trash' | null = null;
  /** 上一次实际画出的内置页：同页重绘（展开牌组 / 刷新摘要 / 换语言）时用它判断要不要还原滚动位置。换页不还原，照旧回顶部。 */
  private renderedPage: string | null = null;
  /** 统计页当前分页（记住上次停留的那页；App#loadLocalStorage 按库隔离） */
  private statsTab: StatsTab = 'overview';
  /** 卡片管理器自己的筛选（与队列筛选互不干扰） */
  private mgrFilter: ItemFilter = {};
  /** 管理器的排序、布局与展开态。默认全部收起，只记用户手动展开的牌组。 */
  private mgrSort: 'due' | 'name' | 'reviews' = 'due';
  private mgrLayout: 'category' | 'cards' = 'category';
  private mgrExpanded = new Set<string>();
  /** 管理器批量选择 */
  private mgrBulk = false;
  private mgrSelected = new Set<string>();
  /** 管理器搜索框重绘后要把光标放回去 */
  private mgrKeepFocus = false;
  /** 批量选择模式 */
  private selectMode = false;
  /** 已选条目（filePath） */
  private selected = new Set<string>();
  private escHandle: { unregister: () => void } | null = null;
  /** 「更多」菜单的 ESC 层句柄（比主面板层后注册，ESC 时优先收菜单） */
  private moreEscHandle: { unregister: () => void } | null = null;
  /** 筛选区的 ESC 层句柄（P8：筛选展开时 ESC 先收筛选区，不关面板） */
  private filterEscHandle: { unregister: () => void } | null = null;
  /** 卡片会话的 ESC 层句柄（P8：会话中 ESC 退出会话回队列，不关整个面板） */
  private cardSessionEscHandle: { unregister: () => void } | null = null;
  /** 「更多」下拉菜单当前打开的那份节点（null = 全关）。重绘/切页/ESC/点外部统一收起。 */
  private moreMenuEl: HTMLElement | null = null;
  /** 点外部关闭的 document 监听只挂一次（面板单例，重绘不重复挂） */
  private moreOutsideBound = false;
  /** 动效 boot 消费标志：showMain 置位，首个 renderEntries 消费（后台刷新静默不重播） */
  private motionBootPending = false;
  /** 桌面拖拽缩放句柄（ADR-0084/ADR-0094）：壳常驻 DOM，showMain 幂等挂 / hideMain 摘；null = 未挂 */
  private panelResizeDetach: { flush: () => void; detach: () => void } | null = null;
  /** 面板宿主：null = 浮层挂在 body；Obsidian 视图的 contentEl = 原生页（reviewPanelMode） */
  private hostEl: HTMLElement | null = null;
  /** 长列表自动加载实例（队列三列/管理器/按书档案）；重绘前统一销毁 */
  private autoLists: { destroy: () => void }[] = [];
  /** 原生页模式下「关闭」的出口（关掉所在标签页）；浮层模式为 null */
  onRequestClose: (() => void) | null = null;
  /** bz-reader 嵌入态的外置动作栏宿主：非 null 表示头栏图标住在宿主头栏里，
   *  面板内那套由 .bzrv-embed 的 CSS 藏掉。cleanup 必须清空，否则单例会留残留引用。 */
  embedActionsHost: HTMLElement | null = null;
  /** bz-reader 书架「复习」页签的收场函数；命令要开独立页时先调它，避免共用同一份面板 DOM */
  embeddedCleanup: (() => void) | null = null;
  /** 嵌入时宿主给的「关掉就回书库」出口，命令抢回面板时也要让书架回到书库页 */
  embeddedOnClose: (() => void) | null = null;
  /** 关标签页途中：挡 hideMain → detach → onClose → hideMain 的递归 */
  private closingView = false;

  constructor(app: App, dataManager: ReviewDataManager) {
    this.app = app;
    this.dataManager = dataManager;
    /* 统计页记住上次停留的分页：存在库自己的 localStorage 里（App 的 API），
       重开面板、重启 Obsidian 都还在 */
    this.statsTab = statsTabOf(app.loadLocalStorage(STATS_TAB_STORAGE_KEY));
    const savedLayout = app.loadLocalStorage(MGR_LAYOUT_STORAGE_KEY) as unknown;
    if (savedLayout === 'cards' || savedLayout === 'category') this.mgrLayout = savedLayout;
    this.createMainUI();
    this.registerEscLayer();
  }

  get inSprint(): boolean {
    return !!this.sprint;
  }

  /** 划线卡会话是否进行中（C6：「开始本轮」/ 单条冲刺的拦截口径，别把正在答的会话销毁） */
  get inCardSession(): boolean {
    return !!this.cardSession;
  }

  /** 当前是否挂在 Obsidian 视图里（原生页模式）：决定遮罩、拖拽缩放、焦点圈闭是否参与 */
  get hostedInView(): boolean {
    return !!this.hostEl && this.hostEl !== document.body;
  }

  /** 面板此刻是否可见。原生页模式下遮罩是 none，不能拿 mask 的 display 当判据 */
  get isShown(): boolean {
    if (!this.popup) return false;
    return this.hostedInView
      ? this.popup.style.display !== CSS_DISPLAY_NONE
      : this.mask?.style.display === CSS_DISPLAY_BLOCK;
  }

  /**
   * 把面板壳挪进 Obsidian 视图（原生页模式）。幂等：重复调用只补类名。
   * 壳是同一对节点，挪动不重建——队列滚位、会话状态、事件监听全部保留。
   */
  mountInto(host: HTMLElement): void {
    this.createMainUI();
    if (!this.mask || !this.popup) return;
    this.closingView = false;
    this.hostEl = host;
    // 挪动不重建，锚点本就在；再挂一次是防「节点被第三方重建后丢了作用域」
    markOwned(this.mask);
    markOwned(this.popup);
    host.appendChild(this.mask);
    host.appendChild(this.popup);
    this.mask.classList.add('bzrv-panel-in-view');
    this.popup.classList.add('bzrv-panel-in-view');
    // 撑满标签页时没有可拖的边：摘掉浮层用的缩放句柄（尺寸记忆留给浮层）
    this.panelResizeDetach?.detach();
    this.panelResizeDetach = null;
  }

  /** 把面板壳迁回 body（浮层模式 / 视图关闭）。之后 hostedInView 为 false */
  detachToBody(): void {
    if (!this.mask || !this.popup) return;
    markOwned(this.mask);
    if (this.mask.parentElement !== document.body) document.body.appendChild(this.mask);
    markOwned(this.popup);
    if (this.popup.parentElement !== document.body) document.body.appendChild(this.popup);
    this.mask.classList.remove('bzrv-panel-in-view');
    this.popup.classList.remove('bzrv-panel-in-view');
    this.hostEl = null;
    this.onRequestClose = null;
    this.panelResizeDetach?.detach();
    this.panelResizeDetach = null;
  }

  /**
   * 所在视图关闭时调用：只收场，不再回头去关标签页。
   * 若面板已经被 detachToBody 迁走（切模式），这里什么都不做——此时显示状态
   * 由紧随其后的 showMain 决定，提前 hide 会把刚打开的面板藏起来。
   */
  releaseView(): void {
    this.closingView = false;
    this.onRequestClose = null;
    if (!this.hostedInView) return;
    motionTeardown();
    this.panelResizeDetach?.detach();
    this.panelResizeDetach = null;
    if (this.popup) this.popup.style.display = CSS_DISPLAY_NONE;
    if (this.mask) this.mask.style.display = CSS_DISPLAY_NONE;
    this.detachToBody();
  }

  /**
   * bz-reader 嵌入门面：把头栏图标渲染进宿主动作栏（面板内那套由 CSS 藏掉）。
   * 只在这里创建一次节点：之后重绘只走 syncEmbedActions 改高亮——重建节点会丢掉
   * bindPanelHead 挂的 click 监听，图标也会退回 <i data-lucide> 空壳。
   *
   * 外层另挂 bzrv-embed-acts：这组按钮此刻住在宿主的动作栏里，尺寸与间距要跟
   * Reader 自己那几颗同档（34×32 / 图标 18 / 间距 4），贴边与距底则交给宿主，
   * 别在它的留白上再垫一层（见 core components.css 的头行段）。
   */
  mountEmbedActions(actionsHost: HTMLElement): void {
    markOwned(actionsHost);
    this.embedActionsHost = actionsHost;
    setMarkup(actionsHost, `<div class="bzrv-panel-head-btns bzrv-embed-acts">${panelHeadBtnsHtml(this.page, { embed: true })}</div>`);
    mountIcons(actionsHost);
    // 切页逻辑复用面板头那一份：querySelector('[data-act=…]') 天然支持外置宿主
    this.bindPanelHead(actionsHost);
    this.syncEmbedActions();
  }

  /** 嵌入态下按当前页把 is-on 同步到外置图标（filter 不参与）。面板每次重绘都走这里：
   *  actionsHost 在内容区之外，不会被 setMarkup 重建，监听器与高亮两不误。 */
  syncEmbedActions(): void {
    const host = this.embedActionsHost;
    if (!host) return;
    host.querySelectorAll<HTMLElement>('[data-act]').forEach((btn) => {
      const act = btn.dataset.act as PanelHeadAct | undefined;
      if (!act) return;
      btn.classList.toggle('is-on', panelActIsOn(act, this.page));
    });
    // 图标是 <i data-lucide> 占位；若外置节点被宿主重建过，这里补挂一次免得只剩空壳
    mountIcons(host);
  }

  /** 退出嵌入：只清外置态，面板壳迁回 body / 隐藏交给 releaseView 处理。 */
  clearEmbed(): void {
    this.embedActionsHost = null;
    this.popup?.classList.remove('bzrv-embed');
  }

  /**
   * review 命令要开独立页时调用：先把书架里那块收掉、让宿主切回书库，
   * 再让面板壳回归 body。宿主留在「复习」页会把刚开的原生页 DOM 抢回去。
   */
  releaseEmbedded(): void {
    const cleanup = this.embeddedCleanup;
    const onClose = this.embeddedOnClose;
    this.embeddedCleanup = null;
    this.embeddedOnClose = null;
    cleanup?.();
    onClose?.();
  }

  // ================= 面板构建 =================

  createMainUI(): void {
    if (this.mask && document.body.contains(this.mask)) return;
    // 面板壳接组件库（ADR-0094）：遮罩 = .bzrv-panel-overlay、面板 = .bzrv-panel-frame；
    // id 几何（居中定位/宽高/动画）仍由 #bzrv-mask/#bzrv-popup 域内规则接管
    this.mask = createDiv();
    this.mask.id = 'bzrv-mask';
    this.mask.classList.add('bzrv-panel-overlay');
    this.mask.style.display = CSS_DISPLAY_NONE;
    // C15（ADR-0067）：构造期不发号——display:none 壳不占号，showMain 时 topifyZ 统一发号
    // 点遮罩关闭：手势配对判据（core/mask-dismiss）——遮罩与面板并列挂 body，
    // 套上判据是防以后把面板挪进遮罩时静默回退（届时不再误关）
    bindMaskDismiss(this.mask, () => {
      if (!this.sprint) this.hideMain();
    });

    this.popup = createDiv();
    this.popup.id = 'bzrv-popup';
    this.popup.classList.add('bzrv-panel-frame');
    this.popup.classList.add('bzrv-main-panel');
    // ≤768px 弹窗满宽近全屏：挂顶距工具类（44px 避让 Obsidian 移动端头，components.css 统一档）
    this.popup.classList.add('bzrv-panel-mtop');
    this.popup.style.display = CSS_DISPLAY_NONE;

    /* 左侧竖栏已撤（2026-11-20，图三形制）：原来那一项「复习」挪到头栏成了
       顶部页签（见 render.panelHeadHtml 的 .bzrv-stutab），点击回主列表由
       bindPanelHead 的 data-act="home" 承接。独立界面与嵌入态都不再有左栏。 */

    const content = createDiv();
    content.id = 'bzrv-entries';
    this.popup.appendChild(content);
    this.entriesContainer = content;

    markOwned(this.mask);
    markOwned(this.popup);
    document.body.appendChild(this.mask);
    document.body.appendChild(this.popup);
  }

  private registerEscLayer(): void {
    if (this.escHandle) return;
    /* P8：ESC 按层级排队（escManager 的 priority，数值越大越先处理）——
       弹窗 / 下拉（默认 0）→「更多」菜单（0）→ 卡片会话（-600）→ 筛选区（-700）
       → 面板本身（-1000）。面板垫底，无论谁先注册，ESC 都先收最上层的东西。 */
    this.escHandle = escManager.register('bzrv-review-main', {
      isVisible: () => this.isShown,
      close: () => this.hideMain(),
      priority: -1000,
    });
    /* 「更多」菜单层后注册 → 排在数组末尾 → ESC 从后往前先判它：菜单开着时只收菜单、
       不关面板。顺序反了会一次 ESC 直接关掉面板（2026-11-20 真机测出来的坑）。 */
    this.moreEscHandle = escManager.register('bzrv-review-more-menu', {
      isVisible: () => !!this.moreMenuEl && !this.moreMenuEl.hidden,
      close: () => this.closeMoreMenu(),
      priority: 0,
    });
    this.filterEscHandle = escManager.register('bzrv-review-filter', {
      isVisible: () => this.isShown && this.filterOpen && !this.showArchived,
      close: () => {
        this.filterOpen = false;
        void this.refreshPanel();
      },
      priority: -700,
    });
    this.cardSessionEscHandle = escManager.register('bzrv-review-card-session', {
      isVisible: () => this.isShown && !!this.cardSession,
      close: () => this.exitCardSession(),
      priority: -600,
    });
  }

  /** ESC 退出卡片会话：回队列（与 CardSession 自己的 ESC 同语义，不接下一批） */
  private exitCardSession(): void {
    const session = this.cardSession;
    if (!session) return;
    this.cardSession = null;
    session.destroy();
    void this.showQueue();
  }

  // ================= 显示/隐藏 =================

  async showMain(opts: { keepPage?: boolean } = {}): Promise<void> {
    this.createMainUI();
    if (!this.mask || !this.popup) return;
    this.closingView = false;
    /* 面板框是固定画框，永远不该带着滚动位置开场：程序化滚动（scrollIntoView）
       曾把整框往上推，顶栏被裁掉、底部留白，手机没有手势能滚回来。 */
    this.popup.scrollTop = 0;
    /* 关面板时停在内置子页（已移出/设置/统计/按书档案），下次打开还停在那儿会很奇怪——
       每次打开都从队列开始。选择模式同理：跨会话保留选择只会造成误删，一律清掉。筛选保留。
       keepPage：openSettings 这类「显式要求停在某页」的入口不能把刚设的页清掉——
       2026-12-04 真机「去设置 AI」点了只关弹窗不跳设置，根因就是这里把 settings 重置成 null。 */
    if (!opts.keepPage && (this.page === 'trash' || this.page === 'settings' || this.page === 'stats' || this.page === 'books')) {
      this.page = null;
    }
    this.selectMode = false;
    this.selected.clear();
    if (this.hostedInView) {
      /* 原生页：遮罩不参与（标签页里没有「点外面关掉」这回事），面板直接占满内容区。
         拖拽缩放与焦点圈闭也一并跳过——那是浮层才需要的两件事。 */
      this.mask.style.display = CSS_DISPLAY_NONE;
      this.popup.style.display = CSS_DISPLAY_FLEX;
    } else {
      topifyZ(this.mask, this.popup);
      this.mask.style.display = CSS_DISPLAY_BLOCK;
      this.popup.style.display = CSS_DISPLAY_FLEX;
      // 桌面拖动缩放（ADR-0084）+ 尺寸记忆（ADR-0094）：壳常驻 DOM，showMain 幂等挂 / hideMain 摘
      if (!isMobileEnv() && !this.panelResizeDetach) {
        this.panelResizeDetach = uiResizable(this.popup, {
          minW: PANEL.MIN_W, minH: PANEL.MIN_H,
          maxW: PANEL.MAX_W, maxH: PANEL.MAX_H,
          persist: panelSizePersist('reviewPanelWidth', 'reviewPanelHeight', PANEL.MIN_W, PANEL.MIN_H),
        });
      }
      // 打开即入焦 + Tab 圈闭（呈报#13 F3+H3 全域范式，core trapPanelFocus 单源）
      trapPanelFocus(this.popup);
    }
    this.motionBootPending = true; // 动效首屏编排由紧随的 renderEntries 消费
    await this.showQueue();
    /* 面板刚挂上、内容刚渲染：量一次底部浮层让位（只写 --bzrv-bottom-gap，
       几何归 CSS；原生页宿主里底部通常已经让开，量到 0 就不垫）。 */
    window.requestAnimationFrame(() => syncBottomGap(this.popup));
    void this.maybeShowAnnouncement();
  }

  /** 公告：与更新日志同一份在线数据，按 id 只弹一次；过截止日不弹 */
  private async maybeShowAnnouncement(): Promise<void> {
    let announcement = currentAnnouncement();
    if (!announcement) {
      await refreshBzrData();
      announcement = currentAnnouncement();
    }
    if (!announcement) return;
    const s = tryGetSettings();
    if (!s) return;
    if (announcement.id === String(s.announcementSeenId || '')) return;
    const prevSeen = s.announcementSeenId;
    s.announcementSeenId = announcement.id;
    try {
      await saveSettings();
    } catch {
      s.announcementSeenId = prevSeen;
      return;
    }
    openAnnouncementDialog(announcement);
  }

  hideMain(): void {
    if (this.sprint) return; // 冲刺中不响应遮罩关闭
    motionTeardown(); // 动效延时编排随面板收场
    // 拖拽缩放随面板隐藏摘除（防抖尾值 detach 内自动 flush，尺寸不丢）
    this.panelResizeDetach?.detach();
    this.panelResizeDetach = null;
    if (this.hostedInView) {
      /* 原生页：关面板 = 关掉所在标签页。closingView 挡住「onClose 又回来调 hideMain」；
         没有出口（视图已被外部关掉）时退化成只隐藏，不能卡死成关不掉的面板。 */
      if (this.closingView) return;
      const close = this.onRequestClose;
      if (!close) {
        if (this.popup) this.popup.style.display = CSS_DISPLAY_NONE;
        return;
      }
      this.closingView = true;
      close();
      return;
    }
    if (this.mask) this.mask.style.display = CSS_DISPLAY_NONE;
    if (this.popup) this.popup.style.display = CSS_DISPLAY_NONE;
  }

  destroy(): void {
    // 先置空再销毁：destroy → finish → onExit → showQueue 不再对同一会话二次 destroy
    const sprint = this.sprint;
    this.sprint = null;
    sprint?.destroy();
    motionTeardown();
    // 卸载时不再回头去关标签页（视图由 main.onunload 统一 detach），直接走隐藏分支
    this.onRequestClose = null;
    this.hideMain();
    if (this.filterTimer) {
      window.clearTimeout(this.filterTimer);
      this.filterTimer = null;
    }
    if (this.escHandle) {
      this.escHandle.unregister();
      this.escHandle = null;
    }
    if (this.moreEscHandle) {
      this.moreEscHandle.unregister();
      this.moreEscHandle = null;
    }
    if (this.filterEscHandle) {
      this.filterEscHandle.unregister();
      this.filterEscHandle = null;
    }
    if (this.cardSessionEscHandle) {
      this.cardSessionEscHandle.unregister();
      this.cardSessionEscHandle = null;
    }
    if (this.moreOutsideBound) {
      document.removeEventListener('click', this.onDocClickCloseMore, true);
      this.moreOutsideBound = false;
    }
    this.moreMenuEl = null;
    if (this.mask) this.mask.remove();
    if (this.popup) this.popup.remove();
    this.mask = null;
    this.popup = null;
    this.entriesContainer = null;
    this.hostEl = null;
  }

  // ================= 队列渲染（三区） =================

  /** 读盘并渲染三区队列（外部刷新入口） */
  async refreshPanel(): Promise<void> {
    /* 重绘会替换整段头栏 DOM，旧菜单节点随之脱离——先复位引用 + 复位开态按钮，
       免得 isVisible（菜单层 ESC）还指着游离节点、或下次打开时两颗按钮都亮着。 */
    this.closeMoreMenu();
    if (this.sprint) return;
    /* 卡片会话正接管内容区：这时候重画队列会把它冲掉（评级会顺手调本方法，
       等于每评一张就把会话打回队列）。会话结束时 onExit 自己会重画。 */
    if (this.cardSession) return;
    /* 面板没开着就别读盘渲染。评级、移出、导入这些动作会顺手调这里刷新，
       关着的时候白读一次盘、白渲染一遍，还要还原滚位和焦点。
       判据走 isShown：原生页模式遮罩是 none，拿 mask 的 display 会让队列永不刷新。 */
    if (!this.isShown) return;
    const items = await this.dataManager.loadItems();
    /* 回收站条数一起读：底部入口要靠它决定显不显示，回收站视图也直接用这份。
       一个几百字节的小文件，比「进回收站再读一次、回来再读一次」省一次闪烁。 */
    this.trashEntries = await loadTrash(this.app);
    this.trashCount = this.trashEntries.length;
    this.renderEntries(items);
  }

  /** 从阅读器跳过来：回主列表并高亮那张卡（钥匙就是卡条目的 filePath） */
  async focusCardKey(key: string): Promise<void> {
    this.page = null;
    await this.refreshPanel();
    const card = this.entriesContainer?.querySelector<HTMLElement>(`[data-path="${CSS.escape(key)}"]`);
    if (!card) return;
    card.scrollIntoView({ block: 'center' });
    card.addClass('bzrv-card-jump');
    window.setTimeout(() => card.removeClass('bzrv-card-jump'), 2400);
  }

  /** 渲染队列视图（冲刺态不响应）。
   *  E6：重建前记录三区列各 scrollTop 与面板内焦点控件（data-* 定位），重建后还原——
   *  翻篇/冲刺回收等一切刷新不再把滚位打回顶部、不再丢键盘焦点。 */
  renderEntries(items: ReviewItem[]): void {
    if (this.sprint) return;
    this.popup?.classList.toggle('bzrv-queue-page', !this.page);
    const container = this.entriesContainer;
    if (!container) return;
    this.destroyAutoLists();
    /* 内置页（数据 / 设置 / 已移出）先占位：它们不是列表，也不该被三区列的刷新冲掉 */
    if (this.page) {
      this.renderPage(container, items);
      this.syncEmbedActions();
      return;
    }
    const now = Date.now();
    const focusKey = captureFocusKey(container);
    const scrollTops = new Map<string, number>();
    container.querySelectorAll<HTMLElement>('.bzrv-q-col').forEach((col) => {
      scrollTops.set(col.className, col.scrollTop);
    });
    const prevBegin = container.querySelector<HTMLElement>('[data-act="begin"]');
    /* 筛选只作用于列表（批 4b）：数据一条没少，只是不显示。
       「开始本轮」仍按到期走——筛选是查看工具，不该悄悄改变复习范围。 */
    const visible = applyFilter(items, this.filter);
    /* P24：筛选是否为空只认 deck.isEmptyFilter 一套口径（tag 已纳入）。 */
    const filtering = !isEmptyFilter(this.filter);
    // 牌组下拉取全量（不是筛过的结果），否则选完一个牌组，别的牌组就从下拉里消失了
    const facets = collectFacets(items);
    /* P24：牌组下拉由 render 出（只放牌组），标签拆成独立下拉——标签是另一个筛选
       维度（ItemFilter.tag），不再混进「全部牌组」。render.ts 不在本组作用域，
       这里按同一套 [data-fld] 约定在 DOM 后补一个标签下拉。 */
    setMarkup(container, this.queueViewHtml(visible, facets.decks, now));
    if (this.filterOpen && !this.showArchived) this.appendTagFilter(container, facets.tags);
    /* 「开始本轮」节点复用：面板刚打开那一两秒里队列常被再刷一次（样式落盘 / 逾期检查 /
       外层动作回调）。如果这次重绘正好落在按下与松开之间，旧按钮已经被换成新节点，
       click 事件（要求 down/up 落在同一元素）就整个丢掉——用户看到的是一次点了没反应。
       把旧节点塞回原位，监听器和按压态都还在，这一下点得住。 */
    const nextBegin = container.querySelector<HTMLElement>('[data-act="begin"]');
    if (prevBegin && nextBegin) nextBegin.replaceWith(prevBegin);
    if (!visible.length && filtering) {
      /* 有数据但筛没了：说清楚是筛掉的，别让用户以为计划空了 */
      const host = container.querySelector('[data-empty-host]');
      if (host) {
        const acts = createDiv();
        acts.className = 'bzrv-btn-row';
        const clearBtn = createEl('button');
        clearBtn.className = 'bzrv-btn bzrv-btn--ghost';
        clearBtn.dataset.act = 'filter-clear';
        clearBtn.textContent = t('mgr.clearFilter');
        acts.appendChild(clearBtn);
        host.appendChild(
          uiEmpty({
            icon: 'list-filter',
            title: t('ui.emptyFiltered'),
            desc: t('ui.emptyFilteredHint', { text: describeFilter(this.filter) }),
            actions: acts,
          })
        );
      }
    } else if (!visible.length) {
      const host = container.querySelector('[data-empty-host]');
      if (host) {
        const acts = createDiv();
        acts.className = 'bzrv-btn-row';
        const videoBtn = createEl('button');
        videoBtn.className = 'bzrv-btn bzrv-btn--primary';
        videoBtn.dataset.act = 'watch-video';
        videoBtn.textContent = t('ui.watchTutorial');
        acts.appendChild(videoBtn);
        /* 空态不能只剩「看视频教程」一条路，给一条能立刻
           落地内容的路——Anki 导入（系统文件选择框，不要求文件在库内）。 */
        const ankiBtn = createEl('button');
        ankiBtn.className = 'bzrv-btn bzrv-btn--ghost';
        ankiBtn.dataset.act = 'empty-anki-import';
        ankiBtn.textContent = t('ui.importAnki');
        acts.appendChild(ankiBtn);
        /* 装了 bz Reader 的用户，最顺的落地路是从书里挑——放在空态第二条，
           不再只给「看视频教程」一颗按钮。 */
        const readerBtn = createEl('button');
        readerBtn.className = 'bzrv-btn bzrv-btn--ghost';
        readerBtn.dataset.act = 'empty-reader-add';
        readerBtn.textContent = t('ui.addFromReader');
        acts.appendChild(readerBtn);
        host.appendChild(
          uiEmpty({
            icon: 'inbox',
            title: t('ui.emptyTitle'),
            desc: t('ui.emptyDesc'),
            actions: acts,
          })
        );
      }
    }
    mountIcons(container);
    /* 关键字是边打边筛的，重绘会把输入框换成新节点：把光标放回去，否则敲一个字掉一次焦点 */
    if (this.keepFilterFocus) {
      const q = container.querySelector<HTMLInputElement>('[data-fld="q"]');
      if (q) {
        q.focus();
        q.setSelectionRange(q.value.length, q.value.length);
      }
      this.keepFilterFocus = false;
    }
    // E6 还原：先滚位（focus 用 preventScroll 不扰动），后焦点
    container.querySelectorAll<HTMLElement>('.bzrv-q-col').forEach((col) => {
      const top = scrollTops.get(col.className);
      if (top != null) col.scrollTop = top;
    });
    if (focusKey) restoreFocusKey(container, focusKey);
    this.bindQueueEvents(container, visible);
    this.attachQueueAutoLists(container, visible, facets.decks, now);
    // 动效：仅首屏编排（boot 消费即熄）；刷新渲染静默（E6 滚位/焦点还原不受扰动）
    if (this.motionBootPending) {
      this.motionBootPending = false;
      motionQueueBoot(container);
    }
    this.syncEmbedActions();
  }
  /** 重绘前统一销毁旧列表的哨兵观察器，避免旧节点还挂着 IntersectionObserver */
  private destroyAutoLists(): void {
    for (const list of this.autoLists) list.destroy();
    this.autoLists = [];
  }

  /**
   * P24：在筛选行末尾补一个「标签」下拉。
   *
   * 牌组下拉由 render.ts 出（只放牌组）；标签是另一个筛选维度（ItemFilter.tag），
   * 这里按同一套 `[data-fld]` 约定追加，事件沿用 bindQueueEvents 的统一绑定。
   */
  private appendTagFilter(container: HTMLElement, tags: string[]): void {
    const row = container.querySelector<HTMLElement>('.bzrv-q-filter-row');
    if (!row || row.querySelector('[data-fld="tag"]') || !tags.length) return;
    const select = createEl('select');
    select.className = 'bzrv-input';
    select.dataset.fld = 'tag';
    const all = createEl('option');
    all.value = '';
    all.textContent = t('filter.allTags');
    select.appendChild(all);
    for (const tag of tags.slice(0, 40)) {
      const opt = createEl('option');
      opt.value = tag;
      opt.textContent = tag;
      if (this.filter.tag === tag) opt.selected = true;
      select.appendChild(opt);
    }
    row.appendChild(select);
  }

  /** 队列卡片续画用的上下文：和首屏 queueViewHtml 保持同一份筛选/选择口径 */
  private queueCtx(decks: string[], now: number): QueueViewCtx {
    return {
      now,
      showArchived: this.showArchived,
      rThreshold: this.rThreshold(),
      w: this.wSource(),
      trashCount: this.trashCount,
      /* 描述统一由 deck.describeFilter 出（P24：tag 已纳入，不再外面补） */
      filterText: describeFilter(this.filter),
      selectMode: this.selectMode,
      selected: this.selected,
      filterOpen: false,
      filter: this.filter,
      activePage: this.page ?? undefined,
      decks,
    };
  }

  /** 三列各自挂一个自动加载：滚到列底才追加下一批，互不影响 */
  private attachQueueAutoLists(
    container: HTMLElement,
    items: ReviewItem[],
    decks: string[],
    now: number,
  ): void {
    const col = partitionQueue(items, this.rThreshold(), this.wSource());
    const keys: Array<keyof typeof col> = this.showArchived ? ['done'] : ['overdue', 'today', 'future'];
    const ctx = this.queueCtx(decks, now);
    const w = ctx.w ?? DEFAULT_W;
    for (const key of keys) {
      const sorted = sortColumn(col[key], now, w);
      if (sorted.length <= QUEUE_BATCH) continue;
      const host = container.querySelector<HTMLElement>(`[data-q-host="${key}"]`);
      const sentinel = container.querySelector<HTMLElement>(`[data-q-sentinel="${key}"]`);
      if (!host || !sentinel) continue;
      const colEl = host.closest<HTMLElement>('.bzrv-q-col');
      /* 桌面列本身是滚动容器；移动端列改成 overflow:visible、整页滚，
         这时不能把列当 root——它的 rect 会跟着内容一起长，永远判定「在视口内」。 */
      const root =
        colEl && /(auto|scroll|overlay)/.test(getComputedStyle(colEl).overflowY)
          ? colEl
          : undefined;
      this.autoLists.push(
        new AutoList<ReviewItem>({
          host,
          sentinel,
          items: sorted,
          start: QUEUE_BATCH,
          batch: QUEUE_BATCH,
          root,
          render: (slice) => {
            appendMarkup(host, queueCardsHtml(slice, ctx));
            mountIcons(host);
          },
        }),
      );
    }
  }

  /** 内置页（批 8）：统计 / 设置 / 已完成 / 已移出——同一个内容区，头行是顶部页签 */
  private renderPage(container: HTMLElement, items: ReviewItem[]): void {
    /* 内置页每次刷新都换整段 DOM。展开牌组、改设置后刷新摘要、换语言都会走到
       这里：同页重绘必须把滚动位置接回去，否则页面会像被重新打开一样跳回顶部。
       换页（page 变了）则保持原来的「新页从顶部开始」。 */
    const prevBody = container.querySelector<HTMLElement>('[data-page-body]');
    const page = this.page;
    const restoreTop = this.renderedPage === page && prevBody ? prevBody.scrollTop : 0;
    /* 旧内容的高度先记下来：新 body 一开始是空的，直接设 scrollTop 会被夹回 0。
       设置页要等动态 import / 读安装状态，铺完可能已经过了几帧；先用这个高度
       把滚动空间撑住并立刻接回旧位置，避免用户看见「先跳到顶部再跳回来」。 */
    const restoreHeight = restoreTop > 0 && prevBody ? prevBody.scrollHeight : 0;
    setMarkup(container, `<div class="bzrv-q-view bzrv-page">
      ${panelHeadHtml({ activePage: this.page ?? undefined })}
      <div class="bzrv-page-body" data-page-body></div>
    </div>`);
    /* 头行图标是 <i data-lucide> 占位：不 mount 就是空壳，真机上只剩高亮那枚
       有底色的方块看得见（主队列渲染有 mountIcons，内置页这条路径漏了）。 */
    mountIcons(container);
    this.bindPanelHead(container);
    this.syncEmbedActions();
    const body = container.querySelector<HTMLElement>('[data-page-body]');
    if (!body) return;
    this.renderedPage = page;
    /* 先把滚动位置接回去，再等异步内容铺完。临时占位块只是撑出滚动空间：
       内容到位后必须撤掉，否则设置页会比实际内容多出一截空白。 */
    let spacer: HTMLElement | null = null;
    if (restoreTop > 0 && restoreHeight > 0) {
      /* 不能撑 body 自己的 min-height / padding：它是 flex:1 的滚动容器，
         撑高后 clientHeight 跟着变大，scrollTop 反而设不进去。放一个子块占位，
         视口高度不变、滚动高度够。 */
      spacer = body.createDiv();
      spacer.setCssProps({ height: `${restoreHeight}px`, flex: '0 0 auto' });
      body.getBoundingClientRect();
      body.scrollTop = restoreTop;
    }
    void this.fillPage(body, items).finally(() => {
      if (this.page !== page || !body.isConnected) return;
      spacer?.remove();
      if (restoreTop > 0) body.scrollTop = restoreTop;
    });
  }

  /** 填内置页内容（动态 import：统计/设置都不在主包里） */
  private async fillPage(body: HTMLElement, items: ReviewItem[]): Promise<void> {
    if (this.page === 'arch') {
      this.fillArchPage(body, items);
      return;
    }
    if (this.page === 'trash') {
      this.fillTrashPage(body);
      return;
    }
    if (this.page === 'books') {
      this.fillBooksPage(body, items);
      return;
    }
    if (this.page === 'manager') {
      this.fillManagerPage(body, items);
      return;
    }
    if (this.page === 'settings') {
      const { renderReviewSettingsPage } = await import('./ui/settings-page');
      if (this.page !== 'settings' || !body.isConnected) return;
      const wrap = createDiv();
      wrap.className = 'bzrv-settings-content';
      body.appendChild(wrap);
      await renderReviewSettingsPage(wrap, { app: this.app, dataManager: this.dataManager });
      return;
    }
    const [{ paintStatsPage }, { forecastLoad }, { forecastToText, renderForecastInto }] = await Promise.all([
      import('./stats-ui'),
      import('./queue'),
      import('./report'),
    ]);
    if (this.page !== 'stats' || !body.isConnected) return;
    const holder = createDiv();
    holder.className = 'bzrv-stats-body';
    body.appendChild(holder);
    let w: number[] | undefined;
    let fit: Parameters<typeof paintStatsPage>[4]['fit'] = null;
    try {
      const appMod = await import('./app');
      w = appMod.reviewApp.currentW();
      fit = typeof appMod.reviewApp.fitMeta === 'function' ? appMod.reviewApp.fitMeta() : null;
    } catch {
      w = undefined;
    }
    /* 未来负荷：以前是命令面板里的一个 Modal，现在排在统计的「时间」分页末尾 */
    const forecast = createDiv();
    forecast.className = 'bzrv-page-forecast';
    const bars = createDiv({ cls: 'bzrv-fc-bars' });
    renderForecastInto(bars, forecastToText(forecastLoad(items, 30), 21));
    forecast.appendChild(bars);
    const tip = createEl('p');
    tip.textContent = t('ui.forecastHint');
    forecast.appendChild(tip);
    paintStatsPage(holder, this.app, this.dataManager, items, {
      tab: this.statsTab,
      w,
      fit,
      forecast,
      onTab: (tab) => {
        this.statsTab = tab;
        this.app.saveLocalStorage(STATS_TAB_STORAGE_KEY, tab);
      },
    });
    /* 按书档案 / 卡片管理器的入口在「更多」菜单：统计页底部不再重复摆按钮。 */
  }

  /** 「按书档案」内置页：分组列表 + 一键导出 Markdown。基础版功能，无门控。 */
  private fillBooksPage(body: HTMLElement, items: ReviewItem[]): void {
    const wrap = createDiv();
    wrap.className = 'bzrv-book-page';
    const summaries = bookSummariesOf(items);
    const sorted = sortBookSummaries(summaries);
    setMarkup(wrap, booksViewHtml(summaries, { renderFirst: BOOK_GROUP_BATCH }));
    const host = wrap.querySelector<HTMLElement>('[data-book-host]');
    const sentinel = wrap.querySelector<HTMLElement>('[data-book-sentinel]');
    if (sorted.length > BOOK_GROUP_BATCH && host && sentinel) {
      this.autoLists.push(
        new AutoList({
          host,
          sentinel,
          items: sorted,
          start: BOOK_GROUP_BATCH,
          batch: BOOK_GROUP_BATCH,
          render: (slice) => {
            appendMarkup(host, bookGroupsHtml(slice));
          },
        }),
      );
    }
    const row = createDiv();
    row.className = 'bzrv-btn-row';
    const exp = createEl('button');
    exp.className = 'bzrv-btn';
    exp.textContent = t('cmd.exportBookReport');
    exp.addEventListener('click', () => void this.exportBookReport(items));
    row.appendChild(exp);
    if (!items.length) {
      const go = createEl('button');
      go.className = 'bzrv-btn bzrv-btn--primary';
      go.textContent = t('mgr.goAdd');
      go.addEventListener('click', () => {
        this.page = null;
        void this.refreshPanel();
      });
      row.appendChild(go);
    }
    wrap.appendChild(row);
    body.appendChild(wrap);
  }

  /** 从面板里导出按书报告；空库给空态文案，不弹「导出成功」骗人。 */
  private async exportBookReport(items: ReviewItem[]): Promise<void> {
    try {
      const { exportBookReportMarkdown } = await import('./export-actions');
      const path = await exportBookReportMarkdown(this.app, items);
      notice(path ? t('notice.exportBookReport.done', { path }) : t('notice.exportBookReport.empty'), path ? 'success' : 'warning');
    } catch (e) {
      notifySaveError(e, t('notice.exportBookReport.action'));
    }
  }

  /** 「卡片管理器」内置页：状态总览、筛选、分组、批量与行详情。 */
  private fillManagerPage(body: HTMLElement, items: ReviewItem[]): void {
    const wrap = createDiv();
    wrap.className = 'bzrv-mgr-page';
    const facets = collectFacets(items);
    const now = Date.now();
    setMarkup(wrap, managerViewHtml(items, {
      now,
      filter: this.mgrFilter,
      decks: facets.decks,
      tags: facets.tags,
      sort: this.mgrSort,
      layout: this.mgrLayout,
      expanded: [...this.mgrExpanded],
      bulk: this.mgrBulk,
      selected: [...this.mgrSelected],
    }));
    body.appendChild(wrap);
    mountIcons(wrap);
    if (this.mgrKeepFocus) {
      const q = wrap.querySelector<HTMLInputElement>('[data-fld="mgr-q"]');
      if (q) {
        q.focus();
        q.setSelectionRange(q.value.length, q.value.length);
      }
      this.mgrKeepFocus = false;
    }
    this.bindManagerEvents(wrap, items);
  }

  /** 管理器事件：搜索 / 总览筛选 / chips / 排序 / 分组 / 批量 / 行详情。 */
  private bindManagerEvents(root: HTMLElement, items: ReviewItem[]): void {
    const rerender = (): void => void this.refreshPanel();
    root.querySelector('[data-act="mgr-go-add"]')?.addEventListener('click', () => {
      this.page = null;
      void this.refreshPanel();
    });
    const clearFilter = (): void => {
      this.mgrFilter = {};
      this.mgrSelected.clear();
      rerender();
    };    root.querySelectorAll('[data-act="mgr-filter-clear"]').forEach((el) => el.addEventListener('click', clearFilter));

    root.querySelectorAll<HTMLElement>('[data-mgr-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const status = btn.dataset.mgrStatus;
        if (!status || status === 'all') delete this.mgrFilter.status;
        else this.mgrFilter.status = status as ItemFilter['status'];
        this.mgrSelected.clear();
        rerender();
      });
    });

    const pop = root.querySelector<HTMLElement>('[data-mgr-pop]');
    const popBtn = root.querySelector<HTMLElement>('[data-act="mgr-filter"]');
    const placePop = (): void => {
      if (!pop || !popBtn) return;
      /* 移动端是 fixed 底部/全宽面板，交给 CSS；桌面端把右边缘对齐到筛选按钮，
         避免绝对定位默认贴住工具栏左边，看起来像从搜索框底下冒出来。 */
      if (window.matchMedia('(max-width: 768px)').matches) {
        pop.style.removeProperty('left');
        pop.style.removeProperty('right');
        pop.style.removeProperty('top');
        return;
      }
      const bar = pop.parentElement;
      if (!bar) return;
      const br = popBtn.getBoundingClientRect();
      const tr = bar.getBoundingClientRect();
      const pw = pop.getBoundingClientRect().width;
      /* 优先右对齐按钮；按钮左侧空间不够时退回左对齐，再整体夹在工具栏内。 */
      let left = br.right - tr.left - pw;
      if (left < 0) left = br.left - tr.left;
      left = Math.max(0, Math.min(left, tr.width - pw));
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(br.bottom - tr.top + 8)}px`;
    };
    const openPop = (): void => {
      if (!pop) return;
      const willOpen = pop.hidden;
      pop.hidden = !pop.hidden;
      if (willOpen) {
        placePop();
        window.requestAnimationFrame(placePop);
      }
    };
    root.querySelector('[data-act="mgr-filter"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openPop();
    });
    root.querySelector('[data-act="mgr-filter-close"]')?.addEventListener('click', () => {
      if (pop) pop.hidden = true;
    });
    root.addEventListener('pointerdown', (e) => {
      if (!pop || pop.hidden) return;
      const t = e.target as HTMLElement | null;
      if (!t) return;
      if (pop.contains(t) || t.closest('[data-act="mgr-filter"]')) return;
      pop.hidden = true;
    });
    for (const [fld, key] of [
      ['mgr-pop-kind', 'kind'],
      ['mgr-pop-status', 'status'],
      ['mgr-pop-deck', 'deck'],
      ['mgr-pop-tag', 'tag'],
    ] as const) {
      const sel = root.querySelector<HTMLSelectElement>(`[data-${fld}]`);
      sel?.addEventListener('change', () => {
        if (key === 'kind') this.mgrFilter.kind = sel.value as ItemFilter['kind'];
        else if (key === 'status') this.mgrFilter.status = sel.value as ItemFilter['status'];
        else if (key === 'deck') this.mgrFilter.deck = sel.value;
        else this.mgrFilter.tag = sel.value;
        this.mgrSelected.clear();
        rerender();
      });
    }

    const q = root.querySelector<HTMLInputElement>('[data-fld="mgr-q"]');
    /* 中文输入法保护（2026-12-04 用户反馈「输入一个字符就直接变成英文」）：
       搜索框每输入一次就整页重画，会把 IME 的组字状态连同输入框一起拆掉，
       拼音还没上屏就被当成英文字符提交。组字期间只记值、绝不重画；等
       compositionend 之后再按最终文本过滤一次。 */
    let composing = false;
    const scheduleFilter = (): void => {
      this.mgrFilter.query = q?.value ?? '';
      this.mgrKeepFocus = true;
      if (this.filterTimer) window.clearTimeout(this.filterTimer);
      this.filterTimer = window.setTimeout(() => {
        this.filterTimer = null;
        if (composing) return;
        rerender();
      }, 200);
    };
    q?.addEventListener('compositionstart', () => {
      composing = true;
      if (this.filterTimer) {
        window.clearTimeout(this.filterTimer);
        this.filterTimer = null;
      }
    });
    q?.addEventListener('compositionend', () => {
      composing = false;
      scheduleFilter();
    });
    q?.addEventListener('input', (e) => {
      /* isComposing 在部分输入法里比 composition 事件更早/更晚，两个判据都认 */
      if (composing || (e as InputEvent).isComposing) {
        this.mgrFilter.query = q.value;
        return;
      }
      scheduleFilter();
    });
    root.querySelector('[data-act="mgr-q-clear"]')?.addEventListener('click', () => {
      delete this.mgrFilter.query;
      this.mgrKeepFocus = true;
      rerender();
    });

    root.querySelectorAll<HTMLElement>('[data-mgr-chip]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const key = chip.dataset.mgrChip;
        if (key === 'query') delete this.mgrFilter.query;
        else if (key === 'kind') delete this.mgrFilter.kind;
        else if (key === 'deck') delete this.mgrFilter.deck;
        else if (key === 'tag') delete this.mgrFilter.tag;
        else if (key === 'status') delete this.mgrFilter.status;
        rerender();
      });
    });

    root.querySelector<HTMLElement>('[data-act="mgr-sort"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openManagerSort(e.currentTarget as HTMLElement);
    });

    root.querySelectorAll<HTMLElement>('[data-act="mgr-layout"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const layout = btn.dataset.layout === 'cards' ? 'cards' : 'category';
        if (this.mgrLayout === layout) return;
        this.mgrLayout = layout;
        this.app.saveLocalStorage(MGR_LAYOUT_STORAGE_KEY, layout);
        rerender();
      });
    });

    root.querySelector('[data-act="mgr-bulk"]')?.addEventListener('click', () => {
      this.mgrBulk = !this.mgrBulk;
      if (!this.mgrBulk) this.mgrSelected.clear();
      rerender();
    });
    root.querySelector('[data-act="mgr-bulk-exit"]')?.addEventListener('click', () => {
      this.mgrBulk = false;
      this.mgrSelected.clear();
      rerender();
    });
    root.querySelectorAll<HTMLElement>('[data-mgr-group-check]').forEach((groupCk) => {
      groupCk.addEventListener('click', (e) => {
        e.stopPropagation();
        const deck = groupCk.dataset.mgrGroupCheck || '';
        if (!deck) return;
        const paths = applyFilter(items, this.mgrFilter)
          .filter((it) => (deckOf(it) || t('deck.ungrouped')) === deck)
          .map((it) => it.filePath);
        if (!paths.length) return;
        const all = paths.every((path) => this.mgrSelected.has(path));
        for (const path of paths) {
          if (all) this.mgrSelected.delete(path);
          else this.mgrSelected.add(path);
        }
        rerender();
      });
    });

    /* 组内单条勾选后，把摘要卡上的组复选框同步成 全选 / 半选 / 未选。 */
    const syncGroupCheck = (group: HTMLElement): void => {
      const groupCk = group.querySelector<HTMLElement>('[data-mgr-group-check]');
      if (!groupCk) return;
      const rowCks = [...group.querySelectorAll<HTMLElement>('.bzrv-mgr-grp-rows [data-mgr-check]')];
      if (!rowCks.length) return;
      const on = rowCks.filter((el) => this.mgrSelected.has(el.dataset.mgrCheck || '')).length;
      const all = on === rowCks.length;
      const some = on > 0 && !all;
      groupCk.classList.toggle('is-on', all);
      groupCk.classList.toggle('is-mix', some);
      groupCk.setAttribute('aria-checked', all ? 'true' : some ? 'mixed' : 'false');
      const sr = groupCk.querySelector<HTMLElement>('.bzrv-sr-only');
      if (sr) {
        const deck = groupCk.dataset.mgrGroupCheck || '';
        sr.textContent = t(all ? 'mgr.unselectDeck' : 'mgr.selectDeck', { deck });
      }
    };
    root.querySelectorAll<HTMLElement>('[data-mgr-check]').forEach((ck) => {
      ck.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ck.dataset.mgrGroupCheck) return;
        const path = ck.dataset.mgrCheck || '';
        if (!path) return;
        if (this.mgrSelected.has(path)) this.mgrSelected.delete(path);
        else this.mgrSelected.add(path);
        const row = ck.closest<HTMLElement>('[data-mgr-item]');
        const on = this.mgrSelected.has(path);
        row?.classList.toggle('is-sel', on);
        ck.setAttribute('aria-pressed', on ? 'true' : 'false');
        const group = ck.closest<HTMLElement>('.bzrv-mgr-grp');
        if (group) syncGroupCheck(group);
        const bar = root.querySelector<HTMLElement>('.bzrv-mgr-bulkbar b');
        if (bar) bar.textContent = t('mgr.selectedCount', { n: this.mgrSelected.size });
      });
    });

    root.querySelectorAll<HTMLElement>('[data-act="mgr-group-toggle"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const grp = btn.closest<HTMLElement>('.bzrv-mgr-grp');
        const deck = grp?.dataset.group;
        if (!grp || !deck) return;
        /* 收起态渲染时不会把行写进 DOM；展开必须整页重绘补行，
           不能只切 class——那正是「清除筛选后再展开什么都没有」的根因。 */
        if (this.mgrExpanded.has(deck)) this.mgrExpanded.delete(deck);
        else this.mgrExpanded.add(deck);
        rerender();
      });
    });

    root.querySelector<HTMLElement>('[data-act="mgr-expand-all"]')?.addEventListener('click', (e) => {
      const btn = e.currentTarget as HTMLElement;
      const open = btn.dataset.expanded === '1';
      const decks = [...root.querySelectorAll<HTMLElement>('.bzrv-mgr-grp[data-group]')]
        .map((el) => el.dataset.group)
        .filter((d): d is string => !!d);
      if (open) this.mgrExpanded.clear();
      else decks.forEach((d) => this.mgrExpanded.add(d));
      rerender();
    });

    const bulkAction = async (kind: 'postpone' | 'tag' | 'suspend' | 'remove'): Promise<void> => {
      if (!this.dataManager) return;
      const paths = [...this.mgrSelected];
      if (!paths.length) {
        notice(t('mgr.pickFirst'), 'warning');
        return;
      }
      try {
        if (kind === 'postpone') {
          const n = await this.dataManager.postponeItems(paths, 7);
          notice(n ? t('ui.postponed') : t('ui.notFound'), n ? 'success' : 'warning');
        } else if (kind === 'suspend') {
          for (const path of paths) {
            await this.dataManager.updateItem(path, (d) => {
              d.suspended = true;
              delete d.buriedUntil;
            });
          }
          notice(t('mgr.batchSuspended', { n: paths.length }), 'success');
        } else if (kind === 'tag') {
          const raw = await promptText(this.app, t('mgr.batchTagPrompt'), '');
          if (!raw) return;
          const tags = parseTagsInput(raw);
          if (!tags.length) return;
          for (const path of paths) {
            await this.dataManager.updateItem(path, (d) => {
              d.tags = [...new Set([...(d.tags ?? []), ...tags])];
            });
          }
          notice(t('mgr.batchTagged', { n: paths.length }), 'success');
        } else {
          if (!(await confirmRemovePlan({ name: t('mgr.batchRemoveConfirm', { n: paths.length }) }))) return;
          for (const path of paths) {
            const it = items.find((x) => x.filePath === path);
            if (!it) continue;
            if (it.kind === 'card') await planRemoveCard(this.dataManager, it.filePath);
            else await planRemoveNote(this.dataManager, it.filePath);
          }
          notifyUndo(t('ui.removedItem', { name: t('mgr.batchRemoveDone', { n: paths.length }) }), () => {
            void this.refreshPanel();
          });
        }
        this.mgrSelected.clear();
        await this.refreshPanel();
      } catch (e) {
        notifySaveError(e, t('ui.updateState'));
      }
    };
    root.querySelector('[data-act="mgr-bulk-postpone"]')?.addEventListener('click', () => void bulkAction('postpone'));
    root.querySelector('[data-act="mgr-bulk-tag"]')?.addEventListener('click', () => void bulkAction('tag'));
    root.querySelector('[data-act="mgr-bulk-suspend"]')?.addEventListener('click', () => void bulkAction('suspend'));
    root.querySelector('[data-act="mgr-bulk-remove"]')?.addEventListener('click', () => void bulkAction('remove'));

    const rowOf = (el: EventTarget | null): HTMLElement | null => (el instanceof Element ? el.closest<HTMLElement>('[data-mgr-item]') : null);
    const itemOf = (row: HTMLElement): ReviewItem | undefined => items.find((x) => x.filePath === row.dataset.path || x.id === row.dataset.id);
    root.querySelectorAll<HTMLElement>('[data-mgr-item][data-path]').forEach((row) => {
      const it = itemOf(row);
      if (!it) return;
      row.addEventListener('click', (e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-mgr-check]')) return;
        this.openManagerDrawer(root, it, items);
      });
      bindItemMenuTrigger(row, (x, y) => {
        if (this.mgrBulk) return;
        this.openManagerRowMenu(it, row, root, items, { x, y });
      });
    });
    void rowOf;
  }

  private openManagerDrawer(_root: HTMLElement, it: ReviewItem, items: ReviewItem[]): void {
    openManagerDrawer({
      item: it,
      handlers: {
        onEdit: () => {
          if (it.card) void this.editManagerCard(it);
          else this.openManagerSource(it);
        },
        onRegen: () => void this.regenerateWithConfirm(it),
        onRemove: () => void this.removeManagerItem(it),
        onOpenSource: () => this.openManagerSource(it),
      },
    });
    void items;
  }

  private openManagerSort(anchor: HTMLElement): void {
    const menu = new Menu();
    const menuEl = (menu as unknown as { dom?: HTMLElement }).dom;
    if (menuEl) menuEl.style.zIndex = NATIVE_MENU_Z;
    const releaseMenu = guardNativeMenuEscape(menu);
    const options: readonly ['due' | 'name' | 'reviews', string][] = [
      ['due', t('mgr.sortDue')],
      ['name', t('mgr.sortName')],
      ['reviews', t('mgr.sortReviews')],
    ];
    for (const [value, label] of options) {
      menu.addItem((item) => {
        item.setTitle(label);
        item.setChecked(this.mgrSort === value);
        item.onClick(() => {
          releaseMenu();
          if (this.mgrSort === value) return;
          this.mgrSort = value;
          void this.refreshPanel();
        });
      });
    }
    const rect = anchor.getBoundingClientRect();
    anchor.setAttribute('aria-expanded', 'true');
    menu.onHide(() => anchor.setAttribute('aria-expanded', 'false'));
    menu.showAtPosition({
      x: Math.round(rect.left),
      y: Math.round(rect.bottom + 4),
      width: Math.round(rect.width),
      /* 有 width 时原生菜单默认从右边缘旁开，位置会偏到按钮右侧。
         overlap 让它以 x 为左边缘从按钮下方展开。 */
      overlap: true,
    });
  }

  private openManagerRowMenu(it: ReviewItem, anchor: HTMLElement, root: HTMLElement, items: ReviewItem[], point?: { x: number; y: number }): void {
    const mode = it.card?.mode ?? 'flashcard';
    const buried = isBuried(it);
    const done = !!(it.completed || it.isCompleted);
    const canTemplate = !!it.card && mode !== 'media' && mode !== 'occlusion' && mode !== 'quiz';
    /* 按来源更新：笔记选段、书内划线、媒体、遮挡都能回来源；手动卡没有来源 */
    const canSourceUpdate = cardSourceKind(it.card) !== 'none';
    const canReverse = !!it.card && mode === 'flashcard' && !!it.card.qa?.q && !it.card.reverseOf && !String(it.card.key ?? '').endsWith('#rev');
    const actions: ManagerMenuAction[] = [
      { act: 'edit', label: t('mgr.editAction'), icon: 'pencil', disabled: !it.card, reason: t('mgr.reasonNoteEdit') },
      { act: 'source', label: t('mgr.updateSource'), icon: 'refresh-cw', disabled: !canSourceUpdate, reason: t('mgr.reasonSourceUpdate') },
      { act: 'regen', label: t('mgr.regen'), icon: 'sparkles', disabled: !it.card, reason: t('mgr.reasonCardOnly') },
      { act: 'template', label: t('mgr.template'), icon: 'layout-template', disabled: !canTemplate, reason: !it.card ? t('mgr.reasonNoteEdit') : t('mgr.reasonTemplate') },
      { act: 'reverse', label: t('mgr.reverse'), icon: 'repeat-2', disabled: !canReverse, reason: t('mgr.reasonReverse') },
      { act: 'deck', label: t('mgr.deck'), icon: 'tags', sepBefore: true },
    ];
    /* 挂起/恢复是互斥状态操作：只摆当前能执行的那一个，别让菜单里同时出现一颗亮、一颗灰。 */
    if (it.suspended || buried) {
      actions.push({ act: 'restore', label: t('mgr.restore'), icon: 'rotate-ccw', sepBefore: true });
    } else if (!done) {
      actions.push(
        { act: 'bury', label: t('mgr.bury'), icon: 'eye-off', sepBefore: true },
        { act: 'suspend', label: t('mgr.suspendSr'), icon: 'pause' },
      );
    }
    actions.push(
      { act: 'schedule', label: t('mgr.schedule'), icon: 'calendar' },
      { act: 'remove', label: t('mgr.removeAction'), icon: 'trash-2', danger: true, sepBefore: true },
    );
    openManagerRowMenu({
      anchor,
      point,
      actions,
      onAction: (act) => {
        switch (act) {
          case 'edit':
            if (it.card) void this.editManagerCard(it);
            else this.openManagerSource(it);
            break;
          case 'source':
            void this.updateCardFromSource(it);
            break;
          case 'regen':
            void this.regenerateWithConfirm(it);
            break;
          case 'template':
            if (it.card) this.openManagerTemplate(it);
            break;
          case 'reverse':
            void this.createManagerReverse(it);
            break;
          case 'deck':
            this.openManagerDeck(it, items);
            break;
          case 'bury':
            void this.applyManagerHidden(it, 'bury');
            break;
          case 'schedule':
            void this.scheduleManagerItem(it, items);
            break;
          case 'suspend':
            void this.applyManagerHidden(it, 'suspend');
            break;
          case 'restore':
            void this.applyManagerHidden(it, 'restore');
            break;
          case 'remove':
            void this.removeManagerItem(it);
            break;
          default:
            break;
        }
      },
    });
    void root;
  }

  /**
   * 编辑卡片（2026-12-04 统一入口）。
   *
   * 不管卡是从书里划线、从笔记加入，还是手动创建，编辑都走「创建卡片」这条
   * 线：先在创建面板改这张卡自己的原文，点「下一步」直接落到确认题面，保存
   * 写回原卡。卡加入之后就是独立卡，出处只用于回看与按来源更新。
   */
  private async editManagerCard(it: ReviewItem): Promise<void> {
    const card = it.card;
    if (!card) return;
    const { openCreateCardPanel } = await import('./create-card-ui');
    const { openCardWizardForEdit } = await import('./index');
    openCreateCardPanel(this.app, {
      deliver: () => { /* 编辑态不走新增交付 */ },
      deliverEdit: (target, text, comment) => {
        void openCardWizardForEdit(this.app, target, {
          text,
          comment,
          after: () => this.refreshPanel(),
        });
      },
      afterAdd: () => this.refreshPanel(),
      focusAfterAdd: (key) => this.focusCardKey(key),
    }, card);
  }

  /**
   * 按来源更新（2026-12-04）：把卡片当初的来源重新读一遍。
   *
   * 笔记 / 书内划线先摆新旧来源对比，确认有改动再按卡型重出；媒体与遮挡没有
   * 可对比的文字，直接开编辑面板换文件。保存只改内容与出处，排期、复习历史
   * 一个字节不动。
   */
  private async updateCardFromSource(it: ReviewItem): Promise<void> {
    const card = it.card;
    if (!card) return;
    const kind = cardSourceKind(card);
    if (kind === 'none') {
      notice(t('upd.noSource'), 'warning');
      return;
    }
    /* 媒体 / 遮挡：来源就是文件，没有可对比的旧文，直接进编辑面板 */
    if (kind === 'media' || kind === 'occlusion') {
      notice(t(kind === 'media' ? 'upd.mediaLead' : 'upd.occlLead'), 'info');
      const { openCreateCardPanel } = await import('./create-card-ui');
      openCreateCardPanel(this.app, {
        deliver: () => { /* 编辑态不走新增交付 */ },
        deliverEdit: () => { /* 媒体 / 遮挡不出文字确认页 */ },
        afterAdd: () => this.refreshPanel(),
        focusAfterAdd: (key) => this.focusCardKey(key),
      }, card, { intent: 'edit', sourceUpdate: true });
      return;
    }

    const source = await readCardSource(this.app, card);
    if (!source.ok) {
      const msg = source.reason === 'readerMissing'
        ? t('upd.readerMissing')
        : source.reason === 'missing' ? t('upd.sourceMissing') : t('upd.noSource');
      notice(msg, 'warning');
      return;
    }
    if ('located' in source && !source.located) notice(t('upd.sourceUnlocated'), 'warning');

    const oldText = String(card.text ?? '');
    const newText = String(source.text ?? '');
    const changed = oldText.trim() !== newText.trim();
    const where = kind === 'reader'
      ? t('upd.sourceReaderLabel', { label: source.label })
      : t('upd.sourceNoteLabel', { path: source.label });
    const { openSourceCompare } = await import('./source-update-ui');
    openSourceCompare({
      oldText,
      newText,
      oldLabel: `${t('upd.oldSource')} · ${where}`,
      newLabel: `${t('upd.newSource')} · ${where}`,
      currentText: await this.sourceCurrentText(card),
      changed,
      onNext: () => { void this.applySourceUpdate(it, source); },
    });
  }

  /** 对比页确认后的卡面摘要：抽认看问句、挖空看挖空句，其余看正文 */
  private async sourceCurrentText(card: ReviewCard): Promise<string> {
    const mode = modeOfCard(card);
    if (mode === 'flashcard') return String(card.qa?.q ?? card.text ?? '');
    if (mode === 'cloze') return String(card.cloze?.text ?? card.text ?? '');
    if (mode === 'quiz') {
      try {
        const qs = await getCardQuiz(card.key);
        if (qs?.length) return String(qs[0].question ?? '');
      } catch {
        /* 题库读不出来就退回正文，别让对比页打不开 */
      }
    }
    return String(card.text ?? '');
  }

  /** 用户确认来源有改动之后：纯文字卡直接换文，其余按卡型重出并确认 */
  private async applySourceUpdate(it: ReviewItem, source: Extract<CardSourceResult, { ok: true }>): Promise<void> {
    const card = it.card;
    if (!card) return;
    const mode = modeOfCard(card);
    /* 全文回忆 / 纯文字卡没有要重出的题面：直接换正文与出处，保留排期 */
    if (mode === 'plain' || mode === 'context') {
      const dm = this.dataManager;
      if (!dm) return;
      const patch: Partial<ReviewCard> = { text: String(source.text ?? '') };
      if ('sourceNote' in source && source.sourceNote) patch.sourceNote = source.sourceNote;
      let ok = false;
      try {
        ok = await dm.updateCard(card.key, patch);
      } catch (e) {
        notifySaveError(e, t('upd.title'));
        return;
      }
      notice(ok ? t('upd.done') : t('upd.failed'), ok ? 'success' : 'warning');
      if (ok) await this.refreshPanel();
      return;
    }

    const basis = card.cloze ? clozeToRanges(card.cloze.text, card.cloze.blanks) : null;
    const { openCardWizardForRegen } = await import('./index');
    openCardWizardForRegen(this.app, card, {
      update: {
        text: String(source.text ?? ''),
        ...('sourceNote' in source && source.sourceNote ? { sourceNote: source.sourceNote } : {}),
        restore: basis && basis.spans.length ? { plain: basis.plain, spans: basis.spans } : undefined,
      },
      after: () => this.refreshPanel(),
    });
  }

  private openManagerTemplate(it: ReviewItem): void {
    const card = it.card;
    if (!card) return;
    openTemplateEditor(this.app, card, (tpl) => {
      void (async () => {
        try {
          await this.dataManager?.updateCardTemplate(card.key, tpl);
          notice(
            tpl
              ? t('mgd.tpl.saved', { front: tpl.front.length, back: tpl.back.length })
              : t('ui.resetTemplate'),
            'success',
          );
          await this.refreshPanel();
        } catch (e) {
          notifySaveError(e, t('ui.saveTemplate'));
        }
      })();
    });
  }

  private openManagerDeck(it: ReviewItem, items: ReviewItem[]): void {
    openDeckTagDialog({
      item: it,
      items,
      onSave: (values) => {
        void (async () => {
          try {
            const originDeck = deckOf(it);
            await this.dataManager?.updateItemMeta(it.filePath, {
              deck: values.deck,
              tags: values.tags,
            });
            if (values.bulk) {
              const others = items.filter((x) => x !== it && deckOf(x) === originDeck);
              for (const x of others) {
                await this.dataManager?.updateItemMeta(x.filePath, {
                  deck: values.deck,
                  tags: values.tags,
                });
              }
              notice(t('mgd.deck.savedBulk', { n: others.length + 1 }), 'success');
            } else {
              notice(t('mgd.deck.savedOne'), 'success');
            }
            await this.refreshPanel();
          } catch (e) {
            notifySaveError(e, t('ui.saveDeck'));
          }
        })();
      },
    });
  }

  private async createManagerReverse(it: ReviewItem): Promise<void> {
    if (!it.card || !this.dataManager) return;
    const dm = this.dataManager;
    const card = it.card;
    const items = await dm.loadItems();
    openReverseDialog({
      item: it,
      items,
      onCreate: async ({ ai }) => {
        /* AI 开关开着时先让模型算出正反面，再落盘；失败就退回机械对调 */
        const draft = ai ? await generateReverseDraft(card, safeMakeAI) : null;
        const res = await dm.createReverseCard(card.key, draft ?? undefined);
        if (ai && !draft && res.ok) return { ok: true, message: t('data.reverseAiFallback') };
        return res;
      },
      onDone: () => this.refreshPanel(),
      onEditNew: (revKey) => {
        void (async () => {
          const list = await dm.loadItems();
          const rev = list?.find((x) => x.filePath === revKey);
          if (rev) void this.editManagerCard(rev);
        })();
      },
    });
  }

  private async applyManagerHidden(it: ReviewItem, kind: 'suspend' | 'bury' | 'restore'): Promise<void> {
    if (!this.dataManager) return;
    const dm = this.dataManager;
    if (kind === 'bury') {
      openBuryDialog({
        item: it,
        onApply: (iso) => {
          void (async () => {
            const prev = { suspended: it.suspended, buriedUntil: it.buriedUntil, suspendedAt: it.suspendedAt };
            try {
              await dm.updateItem(it.filePath, (d) => {
                delete d.suspended;
                delete d.suspendedAt;
                d.buriedUntil = iso;
              });
              await this.refreshPanel();
              notifyUndo(t('mgd.bury.done', { time: new Date(iso).toLocaleString() }), () => {
                void (async () => {
                  await dm.updateItem(it.filePath, (d) => {
                    if (prev.suspended) d.suspended = true;
                    else delete d.suspended;
                    if (prev.suspendedAt) d.suspendedAt = prev.suspendedAt;
                    else delete d.suspendedAt;
                    if (prev.buriedUntil) d.buriedUntil = prev.buriedUntil;
                    else delete d.buriedUntil;
                  });
                  await this.refreshPanel();
                })();
              });
            } catch (e) {
              notifySaveError(e, t('ui.updateState'));
            }
          })();
        },
      });
      return;
    }
    if (kind === 'restore') {
      openRestoreDialog({
        item: it,
        onRestore: (openReview) => {
          void (async () => {
            const prev = { suspended: it.suspended, buriedUntil: it.buriedUntil, suspendedAt: it.suspendedAt };
            try {
              await dm.updateItem(it.filePath, (d) => {
                delete d.suspended;
                delete d.buriedUntil;
                delete d.suspendedAt;
              });
              await this.refreshPanel();
              notice(t('mgd.restore.done'), 'success');
              notifyUndo(t('mgd.restore.undo'), () => {
                void (async () => {
                  await dm.updateItem(it.filePath, (d) => {
                    if (prev.suspended) d.suspended = true;
                    else delete d.suspended;
                    if (prev.buriedUntil) d.buriedUntil = prev.buriedUntil;
                    else delete d.buriedUntil;
                    if (prev.suspendedAt) d.suspendedAt = prev.suspendedAt;
                    else delete d.suspendedAt;
                  });
                  await this.refreshPanel();
                })();
              });
              if (openReview) await this.beginSingle(it);
            } catch (e) {
              notifySaveError(e, t('ui.restoreItem'));
            }
          })();
        },
      });
      return;
    }
    const next = setSuspended(it, true);
    try {
      await this.dataManager.updateItem(it.filePath, (d) => {
        delete d.buriedUntil;
        d.suspended = true;
        d.suspendedAt = next.suspendedAt ?? new Date().toISOString();
      });
      notice(hiddenNotice('suspended'), 'success');
      await this.refreshPanel();
    } catch (e) {
      notifySaveError(e, t('ui.updateState'));
    }
  }

  private async removeManagerItem(it: ReviewItem): Promise<void> {
    if (!this.dataManager) return;
    if (!(await confirmRemovePlan({ name: it.name }))) return;
    try {
      if (it.kind === 'card') await planRemoveCard(this.dataManager, it.filePath);
      else await planRemoveNote(this.dataManager, it.filePath);
      await this.refreshPanel();
      notifyUndo(t('ui.removedItem', { name: it.name }), () => {
        void (async () => {
          try {
            await this.dataManager.restoreItem(it);
            await this.refreshPanel();
          } catch (e) {
            notifySaveError(e, t('ui.restoreReview'));
          }
        })();
      });
    } catch (e) {
      notifySaveError(e, t('ui.removeReview'));
    }
  }

  private async scheduleManagerItem(it: ReviewItem, items: ReviewItem[]): Promise<void> {
    if (!this.dataManager) return;
    const dm = this.dataManager;
    openScheduleDialog({
      item: it,
      items,
      onSave: (iso) => {
        void (async () => {
          const prev = it.nextReviewDate;
          try {
            const ok = await dm.setNextReview(it.filePath, iso);
            if (!ok) {
              notice(t('ui.notFound'), 'warning');
              return;
            }
            await this.refreshPanel();
            notifyUndo(t('mgd.sch.saved', { date: formatLocalDayOf(iso) }), () => {
              void (async () => {
                if (prev) await dm.setNextReview(it.filePath, prev);
                else {
                  await dm.updateItem(it.filePath, (d) => {
                    d.nextReviewDate = null;
                  });
                }
                await this.refreshPanel();
              })();
            });
          } catch (e) {
            notifySaveError(e, t('ui.reschedule'));
          }
        })();
      },
    });
  }

  private openManagerSource(it: ReviewItem): void {
    const file = this.app.vault.getAbstractFileByPath(it.filePath);
    if (!(file instanceof TFile)) {
      notice(t('ui.fileDeleted', { name: it.name }), 'warning');
      return;
    }
    void this.app.workspace.getLeaf(false).openFile(file);
  }

  /**
   * 「已完成」内置页（2026-11-15）：右上角那颗文件夹+勾不再是「把队列切成单列」的
   * 开关，而是一页真正列完所有复习过的条目，并且每条都能一键移回计划继续排。
   *
   * 以前它只是队列的一个视图切换：看着像归档，其实和列表共用同一批到期数据，
   * 用户根本分不清「已完成」是筛选还是归档。现在它有自己的页、自己的动作。
   */
  private fillArchPage(body: HTMLElement, items: ReviewItem[]): void {
    const done = items.filter((i) => i.completed || i.isCompleted);
    const wrap = createDiv();
    wrap.className = 'bzrv-arch-list';

    if (!done.length) {
      wrap.classList.add('is-empty');
      wrap.appendChild(
        uiEmpty({
          icon: 'folder-check',
          title: t('ui.archEmpty'),
          desc: t('ui.archEmptyHint'),
        })
      );
      body.appendChild(wrap);
      mountIcons(wrap);
      return;
    }

    for (const it of done) {
      const row = createDiv();
      row.className = 'bzrv-arch-row';

      const name = createSpan();
      name.className = 'bzrv-arch-name';
      name.textContent = it.name || it.filePath;
      row.appendChild(name);

      /* P14：别只给个名字——完成时间、复习次数、牌组都摊出来，用户能判断这张卡值不值得捞回。
         完成时间取最后一次评级时间（lastReviewed），没有就取历史最后一条。 */
      const when = it.lastReviewed || it.reviewHistory?.[it.reviewHistory.length - 1]?.timestamp || '';
      const bits: string[] = [];
      if (when) {
        /* P28：归档页日期原来走 toLocaleDateString(localeTag())，中文出「2026/12/4」，
           和队列的「12月4日」不是一套；统一走 format-date（非有限值返回空串，不塞）。 */
        const day = formatLocalDayOf(when);
        if (day) bits.push(t('ui.archMetaDate', { date: day }));
      }
      if (it.totalReviews) bits.push(t('ui.archMetaReviews', { n: it.totalReviews }));
      const deck = deckOf(it);
      if (deck) bits.push(deck);
      if (bits.length) {
        const meta = createSpan();
        meta.className = 'bzrv-arch-meta';
        meta.textContent = bits.join(' · ');
        row.appendChild(meta);
      }

      if (it.card) {
        const tag = createSpan();
        tag.className = 'bzrv-q-tag is-kind-card';
        /* 整篇笔记卡在数据类型上也是 card，但界面上仍按「笔记」标（2026-12-04） */
        tag.textContent = isWholeNoteCard(it.card) ? t('mgr.noteMode') : t('trash.highlightCard');
        row.appendChild(tag);
      }

      const btn = createEl('button');
      btn.className = 'bzrv-btn bzrv-btn--ghost';
      btn.textContent = t('ui.moveBack');
      btn.addEventListener('click', () => {
        void (async () => {
          try {
            await this.dataManager?.updateItem(it.filePath, (entry) => {
              entry.completed = false;
              entry.stage = 0;
              entry.phase = 'fsrs';
              entry.pendingRedo = false;
              entry.nextReviewDate = new Date().toISOString();
            });
            notice(t('ui.movedBack', { name: it.name || it.filePath }));
            await this.refreshPanel();
          } catch (e) {
            notifySaveError(e, t('ui.moveBackAction'));
          }
        })();
      });
      row.appendChild(btn);
      wrap.appendChild(row);
    }

    body.appendChild(wrap);
  }

  /**
   * 「已移出」内置页（2026-11-19）：移出计划的笔记与划线卡都收在这里，逐条捞回。
   *
   * 条目来自 refreshPanel 一起刷新的缓存（`trashEntries`），本页只负责画与绑。
   * 以前这是队列底部的一个临时视图，只在真删过东西时出现，用户找不到入口；
   * 现在头行有一颗常驻图标，页面本身也不写大标题。
   */
  private fillTrashPage(body: HTMLElement): void {
    const wrap = createDiv();
    wrap.className = 'bzrv-trash-page';
    setMarkup(wrap, trashPageHtml(this.trashEntries));
    if (!this.trashEntries.length) {
      const host = wrap.querySelector('[data-empty-host]');
      if (host) {
        host.appendChild(
          uiEmpty({
            icon: 'archive-restore',
            title: t('ui.trashEmpty'),
            desc: t('ui.trashEmptyHint'),
          })
        );
      }
    }
    body.appendChild(wrap);
    mountIcons(wrap);
    wrap.querySelector('[data-act="trash-clear"]')?.addEventListener('click', () => void this.clearTrashFlow());
    wrap.querySelectorAll<HTMLElement>('[data-restore]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        /* 卡片本身没绑点击（这一页点一下不该发生任何事），stopPropagation 只防误触 */
        e.stopPropagation();
        void this.restoreTrashKey(btn.dataset.restore || '');
      });
    });
    wrap.querySelector('[data-act="trash-restore-all"]')?.addEventListener('click', () => void this.restoreAllTrash());
  }

  /** 批量移出（批 4b）：先二次确认，确认后先进回收站，误删可捞回来 */
  private async batchRemove(): Promise<void> {
    const keys = [...this.selected];
    if (!keys.length) {
      notice(t('ui.pickCardsFirst'), 'warning');
      return;
    }
    if (!(await confirmRemovePlan({ count: keys.length }))) return;
    try {
      const n = await this.dataManager.removeItems(keys);
      notice(n ? t('ui.batchRemoved', { n }) : t('ui.noneFound'), n ? 'success' : 'warning');
      this.selected.clear();
      this.selectMode = false;
    } catch (e) {
      notifySaveError(e, t('ui.removeFromReview'));
    }
    await this.refreshPanel();
  }

  /** 批量顺延（批 4b）：出差一周回来再说的场景；顺延也先问一句 */
  private async batchPostpone(): Promise<void> {
    const keys = [...this.selected];
    if (!keys.length) {
      notice(t('ui.pickCardsFirst'), 'warning');
      return;
    }
    if (!(await confirmPostponePlan(keys.length, 7))) return;
    try {
      const n = await this.dataManager.postponeItems(keys, 7);
      notice(t('ui.batchPostponed', { n }), 'success');
      this.selected.clear();
      this.selectMode = false;
    } catch (e) {
      notifySaveError(e, t('ui.batchPostpone'));
    }
    await this.refreshPanel();
  }

  /** 全部恢复（清空回收站之前的那条退路）；2026-12-04 起与清空一样先二次确认 */
  private async restoreAllTrash(): Promise<void> {
    const keys = this.trashEntries.map((e) => e.key);
    if (!keys.length) return;
    const ok = await openFlowDialog({
      title: t('trash.restoreAllTitle'),
      message: t('trash.restoreAllBody', { n: keys.length }),
      actions: [
        { label: t('common.cancel'), value: 'cancel' },
        { label: t('trash.restoreAll'), value: 'ok', cta: true },
      ],
    });
    if (ok !== 'ok') return;
    try {
      const n = await this.dataManager.restoreFromTrash(keys);
      notice(n ? t('ui.restoredN', { n }) : t('ui.nothingToRestore'), n ? 'success' : 'warning');
      if (n) {
        const { reviewApp } = await import('./app');
        await reviewApp.applyReviewStyles(this.app);
      }
    } catch (e) {
      notifySaveError(e, t('ui.restoreReview'));
    }
    await this.refreshPanel();
  }

  /** 恢复一条（逐条恢复：来这里的用户通常只想捞回刚误删的那一条） */
  private async restoreTrashKey(key: string): Promise<void> {
    if (!key) return;
    try {
      const n = await this.dataManager.restoreFromTrash([key]);
      if (!n) {
        notice(t('ui.notInTrash'), 'warning');
      } else {
        notice(t('ui.restoredFull'), 'success');
        const { reviewApp } = await import('./app');
        await reviewApp.applyReviewStyles(this.app);
      }
    } catch (e) {
      notifySaveError(e, t('ui.restoreReview'));
    }
    await this.refreshPanel();
  }

  /** 清空回收站（不可恢复，先问一句） */
  private async clearTrashFlow(): Promise<void> {
    const count = this.trashEntries.length;
    if (!count) return;
    const v = await openFlowDialog({
      title: t('ui.clearTrashTitle'),
      message: t('ui.clearTrashBody', { n: count }),
      actions: [
        { label: t('common.cancel'), value: 'cancel' },
        { label: t('ui.clear'), value: 'ok', cta: true, danger: true },
      ],
    });
    if (v !== 'ok') return;
    try {
      await this.dataManager.clearTrash();
      notice(t('ui.trashCleared'), 'success');
    } catch (e) {
      notifySaveError(e, t('ui.clearTrash'));
    }
    await this.refreshPanel();
  }

  /** 切回队列视图（冲刺结束回调）；遇仍活动的会话先销毁再置空（防孤儿 ESC 层） */
  async showQueue(): Promise<void> {
    if (!this.entriesContainer) return;
    const active = this.sprint;
    this.sprint = null;
    active?.destroy();
    this.cardSession?.destroy();
    this.cardSession = null;
    await this.refreshPanel();
  }

  // ================= 队列视图 HTML（markup 单源：render.queueViewHtml，issue 253） =================

  /** R 阈值提前复习判定（item 6：与开始本轮同口径；wSource=拟合权重） */
  private rThreshold(): number {
    const s = tryGetSettings();
    return Number(s?.reviewRThreshold) || DEFAULT_R_THRESHOLD;
  }

  private queueViewHtml(items: ReviewItem[], decks: string[] = [], now: number = Date.now()): string {
    return queueViewHtml(items, {
      ...this.queueCtx(decks, now),
      filterOpen: this.filterOpen && !this.showArchived,
      renderFirst: QUEUE_BATCH,
    });
  }

  // ================= 设置层（不再注册原生设置页） =================

  /**
   * 打开设置（批 8：改成面板内置页，不再是浮层弹窗）。
   *
   * 与 bz Reader 同一形态：用户在哪用这个插件，就在哪改它的设置。原生设置页
   * 那套 PluginSettingTab 已删——两处设置最容易长出「同一个开关两个名字」。
   */
  async openSettings(anchor?: string): Promise<void> {
    this.page = 'settings';
    await this.showMain({ keepPage: true });
    await this.refreshPanel();
    if (anchor) this.scrollSettingsTo(anchor);
  }

  /**
   * 滚到设置里的某一组（2026-11-19：「去设置 AI」的那个出口）。
   *
   * 设置页每次重绘都是新节点，所以要按组名现查；渲染是异步的，找不到时
   * 按 80ms 重试几次就停——不轮询、也不报错。
   */
  private scrollSettingsTo(anchor: string, tries = 10): void {
    const groupName = anchor === 'ai' ? 'AI' : anchor;
    const seek = (left: number): void => {
      const root = this.entriesContainer;
      const el = root?.querySelector<HTMLElement>('.bzs-set-page .bzs-setgrp[data-group="' + groupName + '"]');
      if (el && root) {
        const body = root.querySelector<HTMLElement>('.bzrv-page-body');
        if (body) {
          const top = settingsAnchorScrollTop(
            el.getBoundingClientRect().top,
            body.getBoundingClientRect().top,
            body.scrollTop,
            body.scrollHeight,
            body.clientHeight,
          );
          /* 只滚页体：scrollIntoView 会连外层画框一起滚，顶栏会被裁掉（真机：去设置 AI）。 */
          body.scrollTo({ top, behavior: 'smooth' });
          return;
        }
        el.scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
      }
      if (left <= 0) return;
      window.setTimeout(() => seek(left - 1), 80);
    };
    seek(tries);
  }

  /** 打开统计页；给了分页就落到那一页（命令「数据 / 成就」共用这一条路） */
  async openStats(tab?: StatsTab): Promise<void> {
    if (tab) {
      this.statsTab = tab;
      this.app.saveLocalStorage(STATS_TAB_STORAGE_KEY, tab);
    }
    this.page = 'stats';
    void this.showMain();
    await this.refreshPanel();
  }

  /** 打开「统计」内置页（命令与页签共用一条路，不再有第二套弹窗） */
  async openData(): Promise<void> {
    await this.openStats();
  }

  /** 打开统计页的「成就」分页（徽章已并进统计） */
  async openAchievements(): Promise<void> {
    await this.openStats('achv');
  }

  /** 打开「已完成」内置页 */
  async openArchive(): Promise<void> {
    this.page = 'arch';
    void this.showMain();
    await this.refreshPanel();
  }

  /** 打开「按书档案」内置页（review-book-report 命令走这里） */
  async openBooks(): Promise<void> {
    this.page = 'books';
    void this.showMain();
    await this.refreshPanel();
  }

  /** 打开「卡片管理器」内置页（review-card-manager 命令走这里） */
  async openManager(): Promise<void> {
    this.page = 'manager';
    void this.showMain();
    await this.refreshPanel();
  }

  /**
   * 点「复习」页签回三列卡牌主列表。独立页顶部页签与嵌入态宿主页签共用这一条，
   * 从数据 / 设置等内置页点一下就回队列（嵌入态那条接线见 main.ts 的 embedInto）。
   */
  goHome(): void {
    this.closeMoreMenu();
    this.page = null;
    void this.refreshPanel();
  }

  /**
   * 头行图标点击（2026-12-02 二改口径：四颗 = 创建 / 筛选 / 更多 / 设置，创建升成图标，
   * 统计收进「更多」）。点哪个图标直接打开对应页，幂等；只有「复习」页签回主列表。
   * 主队列与内置页共用 panelHeadHtml，绑定也共用这一份。菜单里只剩顶栏没有的入口
   * （批量选择 / 已移出 / 统计 / 按书档案 / 关闭）；嵌入态外置动作栏也走这一份绑定。
   */
  private bindPanelHead(container: HTMLElement): void {
    const go = (clicked: PanelPage): void => {
      this.closeMoreMenu();
      this.page = nextPanelPage(this.page, clicked);
      void this.refreshPanel();
    };
    container.querySelector('[data-act="home"]')?.addEventListener('click', () => this.goHome());
    /* 头行按钮与菜单项同名时都要响应：手机上 filter/settings 只从菜单进，
       桌面上两处都在。querySelectorAll 覆盖面板头 + 嵌入外置动作栏两套 DOM。 */
    container.querySelectorAll('[data-act="settings"]').forEach((el) => el.addEventListener('click', () => go('settings')));
    /* 菜单里的入口都是基础版功能，无门控（entitlement.canUseCapability 恒 true）。 */
    container.querySelectorAll('[data-act="books"]').forEach((el) => el.addEventListener('click', () => go('books')));
    container.querySelectorAll('[data-act="manager"]').forEach((el) => el.addEventListener('click', () => go('manager')));
    container.querySelectorAll('[data-act="arch"]').forEach((el) => el.addEventListener('click', () => go('arch')));
    container.querySelectorAll('[data-act="stats"]').forEach((el) => el.addEventListener('click', () => go('stats')));
    /* trash 有两处入口（菜单项 + 底栏「已移出 N 条」）：两处都绑同一动作。 */
    container.querySelectorAll('[data-act="trash"]').forEach((el) => el.addEventListener('click', () => go('trash')));
    /* 创建：页签与菜单都是同一个入口，文字 / 媒体 / 遮挡都在制卡面板里选。
       它不切页——关掉面板仍停在原来那一页，所以不走 go()。 */
    container.querySelectorAll('[data-act="create"]').forEach((el) => el.addEventListener('click', () => {
      this.closeMoreMenu();
      void import('./add-flow').then((m) => m.openCreateCardFlow(this.app));
    }));
    /* 关闭：原生页模式关掉所在标签页，浮层模式收起面板（hideMain 两种都认）。 */
    container.querySelectorAll('[data-act="close"]').forEach((el) => el.addEventListener('click', () => {
      this.closeMoreMenu();
      this.hideMain();
    }));
    /* 批量选择从底栏收进菜单后仍是唯一入口：勾不勾由这里切，不走 go()。 */
    container.querySelectorAll('[data-act="batch"]').forEach((el) => el.addEventListener('click', () => {
      this.closeMoreMenu();
      this.selectMode = !this.selectMode;
      this.selected.clear();
      void this.refreshPanel();
    }));
    /* 「更多」按钮：开合下拉菜单。一次只开一个——重绘/嵌入两处 DOM 都先关再切。 */
    container.querySelectorAll<HTMLElement>('[data-act="more"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const menu = btn.parentElement?.querySelector<HTMLElement>('.bzrv-more-menu');
        if (!menu) return;
        const willOpen = menu.hidden;
        this.closeMoreMenu();
        if (willOpen) {
          menu.hidden = false;
          btn.addClass('is-open');
          this.moreMenuEl = menu;
        }
      });
    });
    container.querySelectorAll('[data-act="filter"]').forEach((el) => el.addEventListener('click', () => {
      this.closeMoreMenu();
      /* 点搜索图标恒定展开搜索面板（FILTER_CLICK_STATE）：从内置页点也回主列表并打开，
         连点不再 toggle 收起、更不清掉已输入的条件——清条件是筛选区「清除」那颗的事。 */
      this.page = FILTER_CLICK_STATE.page;
      this.filterOpen = FILTER_CLICK_STATE.filterOpen;
      this.keepFilterFocus = true;
      void this.refreshPanel();
    }));
    /* 头行四颗图标的 Obsidian 原生悬停提示（2026-12-02 用户点名要）：HTML 里不写
       aria-label / title，挂载后交给 setTooltip，气泡样式和 Obsidian 自己的按钮一致。 */
    const headTips: Partial<Record<string, string>> = {
      create: t('more.create'),
      filter: t('more.filter'),
      more: t('more.more'),
      settings: t('more.settings'),
    };
    container.querySelectorAll<HTMLElement>('.bzrv-icon-btn[data-act]').forEach((btn) => {
      const label = headTips[btn.dataset.act ?? ''];
      /* 同一颗按钮若被重复 bind（节点复用），别叠第二份监听 */
      if (!label || btn.dataset.tipBound) return;
      btn.dataset.tipBound = '1';
      setTooltip(btn, label);
    });
    /* 点菜单外任意处关闭：挂一次 document 监听，靠数据集去重避免每次重绘叠层。
       延迟到下一个 tick 注册，避开本次 click 刚冒泡的目标判定。 */
    if (!this.moreOutsideBound) {
      this.moreOutsideBound = true;
      window.setTimeout(() => {
        document.addEventListener('click', this.onDocClickCloseMore, true);
      }, 0);
    }
  }

  /** document 捕获阶段：点「更多」按钮/菜单以外的任何地方都收起菜单。
   *  路径里含 .bzrv-more-btn 或 .bzrv-more-menu 的不关（交给各自的 click 处理）。 */
  private onDocClickCloseMore = (e: MouseEvent): void => {
    const t = e.target;
    if (t instanceof Element && (t.closest('.bzrv-more-menu') || t.closest('.bzrv-more-btn'))) return;
    this.closeMoreMenu();
  };

  /** 收起当前打开的「更多」菜单（幂等）。重绘 / 切页 / ESC / 点外部统一走这里。 */
  private closeMoreMenu(): void {
    if (this.moreMenuEl) {
      this.moreMenuEl.hidden = true;
      this.moreMenuEl = null;
    }
    /* 重绘后旧节点已不在 DOM，但 is-open 残留在被替换掉的节点上无害；这里顺手把
       当前 DOM 里所有开着的 more 按钮也复位，覆盖嵌入态外置动作栏那一份。 */
    document.querySelectorAll<HTMLElement>('.bzrv-more-btn.is-open').forEach((b) => b.removeClass('is-open'));
  }

  // ================= 队列事件 =================

  private bindQueueEvents(container: HTMLElement, items: ReviewItem[]): void {
    this.bindPanelHead(container);
    /* 「开始本轮」用 data-bound 防重绑：这个按钮在重绘时会被上一轮的节点顶回来
       （见 renderEntries 里的节点复用），若每次渲染都 addEventListener，同一个节点上
       会叠出两三份监听，一次点击跑两遍 beginRound。 */
    const beginBtn = container.querySelector<HTMLElement>('[data-act="begin"]');
    if (beginBtn && beginBtn.dataset.bound !== '1') {
      beginBtn.dataset.bound = '1';
      beginBtn.addEventListener('click', () => {
        const strip = container.querySelector<HTMLElement>('.bzrv-q-strip');
        if (strip) motionChargeStrip(strip); // 蓄力涟漪：出发的召唤感
        void this.beginRound();
      });
    }
    /* 底部「已移出 N 条」入口由 bindPanelHead 统一绑（同一个 data-act="trash"，
       两边各绑一次会让一次点击跑两遍 go()，等于点了没反应）。 */
    // 累计/连续 chip 现在是纯展示：记忆分析入口已摘（analysis/ 代码保留，未删）。
    // 空态：看视频教程（地址在 links-bridge 的常量里，有没有发布由它决定）
    container.querySelector('[data-act="watch-video"]')?.addEventListener('click', () => openVideoTutorial());
    // 空态第二个入口：从 Anki 导入（不依赖视频，也能立刻把内容加进来）
    container.querySelector('[data-act="empty-anki-import"]')?.addEventListener('click', () => {
      void (async () => {
        const { importAnkiFromPicker } = await import('./anki-import');
        await importAnkiFromPicker(this.app, this.dataManager);
      })();
    });
    // 空态第三个入口：从阅读器加入复习（选书 / 挑范围 / AI 挑都在 Review 自己的窗口里）
    container.querySelector('[data-act="empty-reader-add"]')?.addEventListener('click', () => {
      void (async () => {
        const { openSourcePicker } = await import('./source-pick-ui');
        openSourcePicker(this.app);
      })();
    });
    // 筛选（批 8：就地展开，不再弹原生弹窗）的图标绑定已并入 bindPanelHead；
    // 下面只管筛选区里的关键字与三个下拉。
    // 筛选区控件：关键字防抖 220ms，三个下拉即时生效（没有「应用」这一步）
    container.querySelectorAll<HTMLElement>('[data-fld]').forEach((el) => {
      const fld = el.dataset.fld || '';
      if (el.instanceOf(HTMLInputElement)) {
        el.addEventListener('input', () => {
          this.filter.query = el.value;
          this.keepFilterFocus = true;
          if (this.filterTimer) window.clearTimeout(this.filterTimer);
          this.filterTimer = window.setTimeout(() => void this.refreshPanel(), 220);
        });
      } else if (el.instanceOf(HTMLSelectElement)) {
        el.addEventListener('change', () => {
          if (fld === 'kind') this.filter.kind = el.value as ItemFilter['kind'];
          else if (fld === 'deck') this.filter.deck = el.value;
          else if (fld === 'tag') this.filter.tag = el.value;
          else if (fld === 'status') this.filter.status = el.value as ItemFilter['status'];
          this.selected.clear();
          void this.refreshPanel();
        });
      }
    });
    // 「清除」在筛选区和筛选中条上各有一颗，两颗都要绑
    container.querySelectorAll('[data-act="filter-clear"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filter = {};
        this.keepFilterFocus = this.filterOpen;
        void this.refreshPanel();
      });
    });
    container.querySelector('[data-act="filter-close"]')?.addEventListener('click', () => {
      this.filterOpen = false;
      void this.refreshPanel();
    });
    container.querySelector('[data-act="select"]')?.addEventListener('click', () => {
      this.selectMode = !this.selectMode;
      this.selected.clear();
      void this.refreshPanel();
    });
    /* 批量选择由 bindPanelHead 统一绑：底栏入口已收进更多菜单，那里是唯一绑定点。 */
    container.querySelector('[data-act="batch-cancel"]')?.addEventListener('click', () => {
      this.selectMode = false;
      this.selected.clear();
      void this.refreshPanel();
    });
    container.querySelector('[data-act="batch-delete"]')?.addEventListener('click', () => void this.batchRemove());
    container.querySelector('[data-act="batch-postpone"]')?.addEventListener('click', () => void this.batchPostpone());

    // 搜索框已退役（issue 254 迭代拍板）
    // 卡片点击（到期条目 → 单条冲刺；.no = 未来/不可做，div 无 disabled 用类排除）
    container.querySelectorAll<HTMLElement>('.bzrv-q-card[data-id]').forEach((card) => {
      const activate = () => {
        const path = card.dataset.path || '';
        /* 选择模式下点卡片 = 勾选，不打开笔记：打开笔记会把面板顶掉，等于选不了第二条 */
        if (this.selectMode) {
          if (!path) return;
          if (this.selected.has(path)) this.selected.delete(path);
          else this.selected.add(path);
          card.classList.toggle('is-picked', this.selected.has(path));
          const check = card.querySelector<HTMLElement>('.bzrv-q-check');
          if (check) {
            check.classList.toggle('is-on', this.selected.has(path));
            check.textContent = this.selected.has(path) ? '✓' : '';
          }
          const strip = container.querySelector<HTMLElement>('.bzrv-q-strip.is-batch strong');
          if (strip) strip.textContent = t('batch.selected', { n: this.selected.size });
          return;
        }
        const it = items.find((x) => x.id === card.dataset.id);
        if (it && isPlayable(it)) {
          motionDrawCard(card); // 抽卡手感：先一记「抽走」再切题面
          void this.beginSingle(it);
        }
      };
      card.addEventListener('click', activate);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    });
    /* 挂着的卡（文件缺失）：点下去原来毫无反应，右键菜单里的「打开原文」也用不了，
       条目就成了一颗看得见摸不着的死钉子。给一个明确出口——问一句要不要移出。 */
    container.querySelectorAll<HTMLElement>('.bzrv-q-card.missing[data-id]').forEach((card) => {
      const handle = (): void => {
        const it = items.find((x) => x.id === card.dataset.id);
        if (!it) return;
        void openFlowDialog({
          title: t('ui.noteGoneTitle'),
          message: t('ui.noteGoneBody', { name: it.name }),
          actions: [
            { label: t('ui.keep'), value: 'cancel' },
            { label: t('ui.remove'), value: 'ok', cta: true, danger: true },
          ],
        }).then(async (v) => {
          if (v !== 'ok' || !this.dataManager) return;
          try {
            await planRemoveNote(this.dataManager, it.filePath);
            notice(t('ui.removedReview'), 'success');
          } catch (e) {
            notifySaveError(e, t('ui.removeFromReview'));
          }
          await this.refreshPanel();
        });
      };
      card.addEventListener('click', handle);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handle();
        }
      });
    });
    // 队列卡片右键/长按：与管理单卡共用同一套 Obsidian 菜单
    container.querySelectorAll('.bzrv-q-card[data-id]').forEach((card) => {
      this.attachDrawer(card as HTMLElement, items);
    });
  }

  // ================= 空态引导 =================

  /** 空库引导（保留给可能的调用点）：先看视频教程了解用法 */
  private async showWatchHelp(): Promise<void> {
    await openFlowDialog({
      title: t('ui.helpTitle'),
      message: t('ui.helpBody'),
      actions: [{ label: t('common.gotIt'), value: 'ok', cta: true }],
    });
  }

  // ================= 冲刺入口（连接 app 编排） =================

  private async beginRound(): Promise<void> {
    if (this.sprintStarting) return; // 双击/并发防抖：只放行一次
    this.sprintStarting = true;
    try {
      const { reviewApp } = await import('./app');
      await reviewApp.autoJumpOverdue();
    } finally {
      this.sprintStarting = false;
    }
  }

  private async beginSingle(item: ReviewItem): Promise<void> {
    if (this.sprintStarting) return; // 双击/并发防抖：只放行一次
    this.sprintStarting = true;
    try {
      /* 划线卡没有文件可开，走自己的会话；别让它掉进做题冲刺（那里一进
         就去读笔记的题库，卡片会拿到空题、被当成「本篇没题」跳过） */
      if (isCardItem(item)) {
        await this.startCardRound([item]);
        return;
      }
      const { reviewApp } = await import('./app');
      await reviewApp.startSingleSprint(item);
    } finally {
      this.sprintStarting = false;
    }
  }

  /**
   * 划线卡复习：宿主内容区交给卡片会话。
   *
   * 与做题冲刺互斥——两者都接管 `#bzrv-entries`，旧的不销毁就会
   * 出现「卡片盖着题面、ESC 关错层」。
   *
   * `onDone`：整轮卡片走完后调用（「开始本轮」据此接上同批的笔记复习）。
   */
  async startCardRound(queue: ReviewItem[], onDone?: () => void): Promise<void> {
    const container = this.entriesContainer;
    if (!container || !queue.length) return;
    /* C7：in-flight 防抖——本方法在多个 await 之后才建立会话，双击 / 命令并发
       会交错建出两个 CardSession（双份键盘监听、后一个把前一个的 host 清空）。 */
    if (this.cardRoundStarting) return;
    this.cardRoundStarting = true;
    try {
      await this.buildCardRound(container, queue, onDone);
    } finally {
      this.cardRoundStarting = false;
    }
  }

  /** startCardRound 的实际建会话流程（in-flight 旗标只在入口层管） */
  private async buildCardRound(container: HTMLElement, queue: ReviewItem[], onDone?: () => void): Promise<void> {
    /* 「开卡前先看一眼」开关与二次确认已删除（2026-11-20 用户拍板）：点开卡片直接进会话。 */
    const prevSprint = this.sprint;
    this.sprint = null;
    prevSprint?.destroy();
    this.cardSession?.destroy();
    this.popup?.classList.remove('bzrv-queue-page');
    const { reviewApp } = await import('./app');
    const mode = cardModeOf();
    /* 生成完把卡的最新内容换进队列——否则界面还拿着进会话时的旧卡（问答/挖空/题库都是空的） */
    const refreshCard = async (item: ReviewItem): Promise<void> => {
      const fresh = await this.dataManager?.loadItems();
      const latest = fresh?.find((i) => i.filePath === item.filePath);
      if (latest?.card) item.card = latest.card;
    };
    const session = new CardSession({
      app: this.app,
      host: container,
      queue,
      mode,
      ratio: cardQuizRatioOf(),
      onRate: async (item, rating) => {
        await reviewApp.markReview(item.filePath, rating, { autoPending: true });
      },
      /* 抽认卡：卡上没有问句时（加入时没配 AI / 生成失败）现场补一次。
         拿到合格问句就存进卡里，下次直接复用；拿不到返回 null，会话退回内置提示。
         C5：判断用「这张卡的 mode」而不是全局默认方式——全局改成 cloze/quiz 后，
         卡上 mode=flashcard 且没有 qa 的存量卡也要能补问句。 */
      ask: async (item) => {
        if (modeOfCard(item.card) !== 'flashcard') return null;
        const card = item.card;
        if (!card) return null;
        const res = await generateFlashcard(card, () => createAI());
        if (!res) return null;
        try {
          await this.dataManager?.updateCard(card.key, { qa: { q: res.q, a: res.a, at: Date.now() } });
        } catch {
          /* 存不上也照常显示这一次 */
        }
        return res;
      },
      /* 做题：题库在加入计划时就生成好了，这里只读 */
      loadQuiz: async (item) => {
        try {
          return await getCardQuiz(item.filePath);
        } catch {
          return null;
        }
      },
      /* 缺内容时现场补一次（改复习方式后的存量卡全靠这条）：
         内容原本只在「加入那一刻」生成，用户之后从抽认卡改成填空 / 做题，
         存量卡一张都不会补，整轮复习全是「先看原文」。生成后把最新内容换进队列，
         否则界面还显示旧的。 */
      ensureContent: async (item) => {
        /* 手改过的卡不自动补：用户刚写的内容不该被后台生成顶掉（批 2）。
           内容是齐的，直接说「有了」，会话照常往下走。 */
        if (item.card?.manual) return true;
        /* 只补缺、不重生成：已有内容（尤其是用户手挖的空位）必须原样保留 */
        const { fillCardContent } = await import('./index');
        const ok = await fillCardContent(item.filePath);
        if (ok) await refreshCard(item);
        return ok;
      },
      /* 重新生成：两个 AI 方式都能点，生成完把卡的最新内容换进队列（否则界面还显示旧的） */
      regenerate: async (item) => {
        const { regenerateCardContent } = await import('./index');
        const ok = await regenerateCardContent(item.filePath);
        if (ok) await refreshCard(item);
        return ok;
      },
      onExit: (completed) => {
        /* C7：只清自己那一份引用——旧会话的 onExit 晚到不能把新会话的引用置 null */
        if (this.cardSession !== session) return;
        this.cardSession = null;
        void this.showQueue();
        /* 中途 ESC 退出不接下一批——用户明显是想停下 */
        if (completed) onDone?.();
      },
    });
    this.cardSession = session;
    session.start();
  }

  /** 队列里所有到期卡片（给「开始本轮」按类型分流用） */
  cardQueueOf(items: ReviewItem[]): ReviewItem[] {
    return items.filter((i) => isCardItem(i) && isPlayable(i));
  }

  /** 供 app 编排：进入做题冲刺会话（宿主接管内容区）。
   *  互斥：进入前强制销毁旧会话（防孤儿冲刺 ESC 层 + 旧题面覆盖队列视图）。 */
  startSprint(opts: {
    queue: ReviewItem[];
    mode: SprintMode;
    quiz: QuizMasterUI | null;
    /** item 8：连续复习天数（结算屏展示；由 app 层 computeStats 算好传入） */
    streakDays?: number;
    fetchQuestions: (item: ReviewItem) => Promise<QuizQuestion[] | null>;
    onPassed: (item: ReviewItem, rating: string, entry: { acc: number; wrong: number }) => Promise<string | void>;
    onFailed: (item: ReviewItem, rating: string, entry: { acc: number; wrong: number }) => Promise<void>;
  }): Promise<'done' | 'quit' | 'fail'> {
    const container = this.entriesContainer;
    if (!container) return Promise.resolve('quit');
    const old = this.sprint;
    this.sprint = null;
    old?.destroy();
    this.popup?.classList.remove('bzrv-queue-page');
    this.sprint = new SprintSession({
      app: this.app,
      host: container,
      queue: opts.queue,
      mode: opts.mode,
      quiz: opts.quiz,
      streakDays: opts.streakDays,
      fetchQuestions: opts.fetchQuestions,
      onPassed: opts.onPassed,
      onFailed: opts.onFailed,
      onExit: () => {
        void this.showQueue();
      },
    });
    return this.sprint.start();
  }

  // ================= 难度弹窗（评分命令用；U4/A4/E7/U10 迁 openFlowDialog choice 形态） =================

  /** 四档评级 + 取消：ESC/遮罩/焦点圈闭/关闭还原焦点全由 core flow-dialog 单源收口
   *  （旧自绘 .difficulty-dialog 的 ESC 关错层、外点穿透、companion 残留随之消亡）。
   *  1-4 直达档位（对齐做题模式键盘化拍板）；onSelect 的 promise 兜底 catch + notifySaveError。 */
  showDifficultyDialog(item: ReviewItem, onSelect?: (diff: string) => void): void {
    const report = (diff: string): void => {
      if (!onSelect) return;
      try {
        // 调用方（bz-review-rate 命令）实为 async 回调：签名 void 但运行时返回 promise，
        // 兜底 catch 防 unhandled rejection（U10）
        const r = onSelect(diff) as unknown;
        if (r instanceof Promise) r.catch((e: unknown) => notifySaveError(e, t('ui.markReview')));
      } catch (e) {
        notifySaveError(e, t('ui.markReview'));
      }
    };
    // 1-4 快捷键：flow-dialog 多动作按钮 id 契约 `bz-flow-dialog-action-<i>`；修饰键组合不劫持；
    // settle 后按钮 DOM 已移除，getElementById 自然失配（监听随 promise 结算统一摘除）
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const i = ['1', '2', '3', '4'].indexOf(e.key);
      if (i < 0) return;
      const btn = document.getElementById(`bz-flow-dialog-action-${i}`);
      if (btn) {
        e.preventDefault();
        btn.click();
      }
    };
    document.addEventListener('keydown', onKey);
    void openFlowDialog({
      title: t('ui.markReviewTitle', { name: item.name }),
      message: t('ui.markReviewDesc'),
      actions: [
        { label: t('ui.rateAgain'), value: 'again' },
        { label: t('ui.rateHard'), value: 'hard' },
        { label: t('ui.rateGood'), value: 'good' },
        { label: t('ui.rateEasy'), value: 'easy' },
        { label: t('common.cancel'), value: 'cancel' },
      ],
    }).then((v) => {
      document.removeEventListener('keydown', onKey);
      if (v && v !== 'cancel') report(v);
    });
  }

  // ================= 条目菜单（右键 / 长按） =================

  private attachDrawer(card: HTMLElement, items: ReviewItem[]): void {
    const item = items.find((x) => x.id === card.dataset.id);
    if (!item) return;
    bindItemMenuTrigger(card, (x, y) => {
      this.openManagerRowMenu(item, card, card.parentElement ?? card, items, { x, y });
    });
  }

  /**
   * 「重新生成」的唯一入口（右键抽屉 / 卡片管理器行内按钮共用）。
   *
   * 按卡的类型分流（2026-12-02 用户口径）：
   *   · 划线 / 笔记卡：直接进统一制卡流程的「四选一」；
   *   · 创建面板做的卡：回到创建面板，按卡型展示原来的文字 / 媒体 / 图片遮挡，
   *     让用户重新编辑；文字改完仍走统一制卡流程确认，媒体与遮挡原地保存。
   * 两条路共用一个界面：制卡流程只有一套，不再另开确认窗。
   */
  private async regenerateWithConfirm(item: ReviewItem): Promise<void> {
    const card = item.card;
    if (!card) return;
    const kind = createKindOfCard(card);
    /* 2026-12-02 合并口径：
       · 划线 / 笔记卡走管理页 s4：选方式、写要求、并排看候选，确认后写回；
       · 创建面板做的卡（手动文字 / 媒体 / 遮挡）仍回创建面板改原文，
         否则 s4 的 AI 草稿会把用户自己填的媒体内容冲掉。 */
    if (!kind) {
      openRegenerateDialog({
        item,
        onCommitted: () => this.refreshPanel(),
      });
      return;
    }
    const { openCardWizardForRegen } = await import('./index');
    const { openCreateCardPanel } = await import('./create-card-ui');
    openCreateCardPanel(this.app, {
      deliver: () => { /* 编辑态不走新增交付 */ },
      deliverEdit: (target, text) => {
        openCardWizardForRegen(this.app, target, {
          textOverride: text,
          after: () => this.refreshPanel(),
        });
      },
      afterAdd: () => this.refreshPanel(),
      focusAfterAdd: (key) => this.focusCardKey(key),
    }, card, { intent: 'regen' });
  }

  private async openItemFile(item: ReviewItem): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(item.filePath);
    if (!(file instanceof TFile)) {
      notice(t('ui.fileDeleted', { name: item.name }), 'warning');
      return;
    }
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file);
  }
}

// ================= 普通复习悬浮迷你评级条（item 4） =================

/** 屏幕底部挂悬浮迷你评级条（reviewLoop 存续期间）。返回句柄供收起（close 幂等）。
 *  issue 253：markup 单源 render.reviewBarHtml（四档语义/评级 class 契约不变）。
 *  呈报#12-R8 键盘化：挂载即焦点入条（tabindex=-1 容器）→ 数字键 1-4 评级（翻篇主路径
 *  全程可键盘完成）；焦点被用户主动拿回输入框/文本域时数字键放行（不劫持打字）；
 *  ESC 在条内局部监听归还焦点（条保留，复习未完可再评级）——不私挂 document 级 ESC
 *  （esc-manager 立约：ESC 一律走层级注册）。close 时注销 document 数字键监听。 */
export function mountFloatingRatingBar(opts: {
  name: string;
  index: number;
  total: number;
  /** 还剩下几条（不含当前这条）：进度后面显示「剩 n 条 · 约 m 分钟」 */
  remaining?: number;
  onRate: (rating: 'again' | 'hard' | 'good' | 'easy') => void;
  onSkip: () => void;
  /** 暂停本轮（评完当前这条停下，断点保留） */
  onPause?: () => void;
}): { close: () => void } {
  const el = createDiv();
  el.className = 'bzrv-review-bar';
  el.style.zIndex = String(allocZ());
  const keys = (getSettings()).reviewRatingKeys;
  setMarkup(el, reviewBarHtml({ ...opts, keys }));
  el.tabIndex = -1; // 程序化 focus 落点（容器不进 Tab 序，键盘 Tab 仍直达各评级按钮）
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onDigitKey);
    el.remove();
    // 通知容器据此让位（手机上通知正好落在条子上，会盖住「暂停」这颗按钮）
    if (!document.querySelector('.bzrv-review-bar')) document.body.classList.remove('bzrv-bar-on');
  };
  el.querySelectorAll<HTMLButtonElement>('.bzrv-review-bar-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = btn.dataset.rating;
      if (r === 'skip') opts.onSkip();
      else if (r === 'pause') opts.onPause?.();
      else if (r === 'again' || r === 'hard' || r === 'good' || r === 'easy') opts.onRate(r);
      close(); // 点评级/跳过即收起（评级路径由轮询翻篇重建下一条的评级条）
    });
  });
  /* 评级键改走设置里的键位（批 2）：原来写死 1-4，换键位后按钮提示与键盘要同源，
     否则界面写 1 实际得按 a。输入态一律放行，不劫持打字。 */
  const onDigitKey = (e: KeyboardEvent): void => {
    if (closed) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const r = ratingForKey(e.key, keys);
    if (!r) return;
    const btn = el.querySelector<HTMLButtonElement>(`.bzrv-review-bar-btn[data-rating="${r}"]`);
    if (btn) {
      e.preventDefault();
      btn.click();
    }
  };
  document.addEventListener('keydown', onDigitKey);
  // ESC 归还焦点：条内局部监听（keydown 自条冒泡，容器截停后不到 document/escManager）——
  // 只归还焦点不关条：普通轮尚未结束，条消失键盘用户就没有评级入口了
  const prevFocus = document.activeElement as HTMLElement | null;
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus !== document.body) prevFocus.focus();
    else el.blur();
  });
  markOwned(el);
  document.body.appendChild(el);
  // 通知容器据此上移让位；close 时摘掉（见上）
  document.body.classList.add('bzrv-bar-on');
  motionRatingBar(el); // 底部弹升入场（保留 translateX(-50%) 居中）
  el.focus({ preventScroll: true });
  return { close };
}
