/* ============================================================
 * bz 组件库 · 共用抽屉/弹窗壳（src/core/ui/sheet.ts）
 *
 * 一套壳，两种形态：≤768px 贴底抽屉（抓手 / 限高 / 安全区 / 键盘抬升），
 * 桌面居中弹窗。消费方：uiModal（标准弹窗）与 openRichDialog（管理页增强弹窗）。
 * 只负责「外壳 + 关闭路径 + 焦点」；头/身/脚的内容由消费方填。
 *
 * 手机键盘：viewport.ts 把键盘占高写进 --bzrv-kb、可视视口高写进 --bzrv-vvh；
 * CSS 用 bottom: var(--bzrv-kb) 把抽屉抬到键盘上方，用
 * max-height: min(calc(var(--bzrv-vvh) - 56px), 86vh) 留出顶部背景。
 * 焦点滚动由 viewport.ensureFocusedVisible 负责——本壳的正文恒挂
 * .bzrv-dialog-body，正好是它的滚动容器口径。
 *
 * 手势：顶部抓手按住下拉超过阈值（或快速甩动）关闭；未过阈值回弹。
 * 动画：手机端从底部滑入、遮罩淡入；关闭反向滑出（减少动态偏好下直接摘除）。
 * ============================================================ */
import { escManager } from '../esc-manager';
import { bindMaskDismiss } from '../mask-dismiss';
import { notifyFloatClosed } from '../home-return';
import { allocZ } from '../z-order';
import { markOwned } from '../scope';
import { firstFocusable, trapFocus } from './focus-trap';

/** 抽屉布局断点：与 components.css 的 @media (max-width: 768px) 必须一致 */
const SHEET_BREAKPOINT = '(max-width: 768px)';
/** 关闭/收起动画时长；与 CSS 的 bzrvSheetOut 保持同档 */
const SHEET_EXIT_MS = 220;

export interface SheetOptions {
  /** 弹窗本体附加类（宽度档 / 域皮肤）；.bzrv-overlay-popup 由壳统一挂 */
  className?: string;
  /** 正文附加类（域内容皮肤）；.bzrv-dialog-body 由壳统一挂 */
  bodyClass?: string;
  /** 传了才建头行，值为头行类（.bzrv-dialog-head / .bzrv-mgd-head） */
  headClass?: string;
  /** 传了才建底行，值为底行类（.bzrv-mgd-foot） */
  footerClass?: string;
  /** 桌面最大宽度 px；手机端恒铺满（CSS 变量只作用于桌面基线） */
  maxWidth?: number;
  /** 无可见标题时的读屏标题 */
  srTitle?: string;
  /** 缺省 true = 点遮罩 / ESC 都能关 */
  closable?: boolean;
  /** 关闭意图拦截（脏表单）：遮罩 / ESC / ✕ 都先走到这里 */
  requestClose?: () => void;
  /** 只拦「手势关闭」（遮罩点击 / 抓手下拉，如脏表单抖一下不关）；返回 false 表示本次不关 */
  onMaskDismiss?: () => boolean | void;
  onClose?: () => void;
  /** 缺省 true = 打开后聚焦；手机端 firstFocusable 自动跳过输入框 */
  autofocus?: boolean;
  /** 缺省 true = Tab 圈闭在弹窗内 */
  focusTrap?: boolean;
  /** ESC 层 id */
  escLayer?: string;
  /** 关闭时通知首页返回总线（uiModal 用） */
  notifyFloatClosed?: boolean;
  /** 打开前先移除同选择器的旧浮层（增强弹窗的单例语义） */
  exclusiveSelector?: string;
  /** 挂到遮罩上的 data-* 标记（如 mgdOverlay） */
  maskData?: Record<string, string>;
  /** 建 DOM 后、挂 body 前调用：消费方在这里填头/身/脚，避免空壳闪一帧 */
  build?: (sheet: SheetHandle) => void;
}

export interface SheetHandle {
  mask: HTMLElement;
  popup: HTMLElement;
  head: HTMLElement | null;
  body: HTMLElement;
  footer: HTMLElement | null;
  close: () => void;
  requestClose: () => void;
}

/** 当前是否手机抽屉布局（按视口断点，不依赖平台判定） */
function isSheetViewport(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(SHEET_BREAKPOINT).matches;
}

/** 减少动态偏好：命中时不做入场/出场动画，直接摘除 */
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 抓手下拉关闭（仅手机布局生效）：
 * - 拖动只改 popup 的 translateY 与遮罩透明度，松手未过阈值回弹；
 * - 下拉超过 90px 或速度超过 0.5px/ms 视为关闭意图，交给 close() 走反向滑出。
 */
function attachGripDrag(popup: HTMLElement, dim: HTMLElement, grip: HTMLElement, dismiss: (fromY?: number) => boolean): void {
  let startY = 0;
  let lastY = 0;
  let startTime = 0;
  let pointerId = -1;

  const reset = (): void => {
    pointerId = -1;
    popup.classList.remove('is-sheet-dragging');
    popup.setCssProps({ transform: '' });
    dim.setCssProps({ opacity: '' });
  };

  grip.addEventListener('pointerdown', (e: PointerEvent) => {
    if (!isSheetViewport()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointerId = e.pointerId;
    startY = e.clientY;
    lastY = e.clientY;
    startTime = performance.now();
    popup.classList.add('is-sheet-dragging');
    grip.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });

  grip.addEventListener('pointermove', (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    lastY = e.clientY;
    const dy = Math.max(0, lastY - startY);
    popup.setCssProps({ transform: `translateY(${dy}px)` });
    dim.setCssProps({ opacity: String(Math.max(0, 1 - dy / 320)) });
  });

  const end = (e: PointerEvent): void => {
    if (e.pointerId !== pointerId) return;
    const dy = Math.max(0, lastY - startY);
    const elapsed = Math.max(1, performance.now() - startTime);
    const velocity = dy / elapsed;
    popup.classList.remove('is-sheet-dragging');
    if (dy > 90 || velocity > 0.5) {
      if (!dismiss(dy)) reset();
    } else reset();
  };

  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

/**
 * 打开共用抽屉/弹窗壳。返回 mask / popup / head / body / footer 与关闭入口。
 * 内容必须在 build 回调里填：壳会等你填完再挂到 body，避免空壳闪一帧。
 */
export function openSheet(opts: SheetOptions = {}): SheetHandle {
  if (typeof document === 'undefined') throw new Error('openSheet 需要在浏览器环境调用');

  // 打开前记录焦点归属，关闭时还原（遮罩 / ESC / requestClose 放行均走 close）
  const prevActive = document.activeElement;
  if (opts.exclusiveSelector) document.querySelector<HTMLElement>(opts.exclusiveSelector)?.remove();

  const mask = createDiv();
  mask.className = 'bzrv-overlay-mask is-sheet-mask';
  mask.style.zIndex = String(allocZ());
  if (opts.maskData) {
    for (const [key, value] of Object.entries(opts.maskData)) mask.dataset[key] = value;
  }

  // 手机抽屉的遮罩底色单独一层：下拉时只淡出这层，弹窗本体保持不透明
  const dim = createDiv();
  dim.className = 'bzrv-sheet-dim';
  mask.appendChild(dim);

  const popup = createDiv();
  popup.className = 'bzrv-overlay-popup is-sheet' + (opts.className ? ` ${opts.className}` : '');
  if (opts.maxWidth) popup.style.setProperty('--bzrv-modal-max-w', `${opts.maxWidth}px`);
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-modal', 'true');
  if (opts.srTitle) {
    const sr = createSpan();
    sr.className = 'bzrv-sr-only';
    sr.textContent = opts.srTitle;
    popup.appendChild(sr);
  }

  let grip: HTMLElement | null = null;
  if (opts.closable !== false) {
    grip = createDiv();
    grip.className = 'bzrv-drawer-grip';
    grip.setAttribute('aria-hidden', 'true');
    popup.appendChild(grip);
  }

  let head: HTMLElement | null = null;
  if (opts.headClass) {
    head = createDiv();
    head.className = opts.headClass;
    popup.appendChild(head);
  }

  const body = createDiv();
  body.className = 'bzrv-dialog-body' + (opts.bodyClass ? ` ${opts.bodyClass}` : '');
  popup.appendChild(body);

  let footer: HTMLElement | null = null;
  if (opts.footerClass) {
    footer = createDiv();
    footer.className = opts.footerClass;
    popup.appendChild(footer);
  }

  let closed = false;
  let finished = false;
  let escHandle: { unregister: () => void } | null = null;
  let releaseTrap: (() => void) | null = null;
  let exitTimer = 0;

  const restoreFocus = (): void => {
    if (prevActive instanceof HTMLElement && prevActive.isConnected) prevActive.focus();
  };

  const finishClose = (): void => {
    if (finished) return;
    finished = true;
    if (exitTimer) {
      window.clearTimeout(exitTimer);
      exitTimer = 0;
    }
    releaseTrap?.();
    releaseTrap = null;
    escHandle?.unregister();
    escHandle = null;
    const wasConnected = mask.isConnected;
    mask.remove();
    // 与旧 uiModal 一致：只有接管过焦点的弹窗才在关闭时还原焦点；
    // 已被新弹窗 exclusiveSelector 摘掉的旧壳不再抢回焦点
    if (wasConnected && opts.focusTrap !== false) restoreFocus();
    opts.onClose?.();
    if (opts.notifyFloatClosed) notifyFloatClosed();
  };

  function close(fromY = 0): void {
    if (closed) return;
    closed = true;
    if (!mask.isConnected) {
      // 已被新弹窗的 exclusiveSelector 摘掉：直接收尾，不再播一段看不见的出场动画
      finishClose();
      return;
    }
    const maskStart = dim.style.opacity;
    popup.classList.remove('is-sheet-dragging');
    popup.setCssProps({ transform: '' });
    dim.setCssProps({ opacity: '' });
    // 从抓手拖到一半松手时，收起动画从当前位移接上，避免先弹回顶部再下滑
    if (fromY > 0) popup.style.setProperty('--bzrv-sheet-drag-y', `${fromY}px`);
    if (maskStart) dim.style.setProperty('--bzrv-sheet-mask-start', maskStart);
    if (isSheetViewport() && !prefersReducedMotion()) {
      popup.classList.add('is-sheet-closing');
      mask.classList.add('is-sheet-closing');
      const onEnd = (e: AnimationEvent): void => {
        if (e.target !== popup) return;
        popup.removeEventListener('animationend', onEnd);
        finishClose();
      };
      popup.addEventListener('animationend', onEnd);
      exitTimer = window.setTimeout(finishClose, SHEET_EXIT_MS + 60);
      return;
    }
    finishClose();
  }

  const attemptClose = (): void => {
    if (opts.requestClose) opts.requestClose();
    else close();
  };

  /** 遮罩点击 / 抓手下拉：先过 onMaskDismiss（脏表单抖动拦截），再走关闭意图。
   *  返回 true = 已交给关闭路径（可能正在出场）；false = 本次被拦下，调用方要把拖拽位移复位。 */
  const dismiss = (fromY = 0): boolean => {
    if (opts.onMaskDismiss?.() === false) return false;
    if (opts.requestClose) {
      opts.requestClose();
      return false;
    }
    close(fromY);
    return true;
  };

  const sheet: SheetHandle = {
    mask,
    popup,
    head,
    body,
    footer,
    close,
    requestClose: attemptClose,
  };

  opts.build?.(sheet);

  mask.appendChild(popup);
  markOwned(mask);
  document.body.appendChild(mask);

  if (opts.closable !== false) {
    // 点遮罩关闭：bindMaskDismiss 会排除「弹窗内按下、遮罩上松手」的跨元素手势
    bindMaskDismiss(mask, dismiss);
    escHandle = escManager.register(opts.escLayer ?? 'bzrv-sheet', {
      isVisible: () => mask.isConnected && !closed,
      close: attemptClose,
    });
  }

  if (opts.focusTrap !== false) releaseTrap = trapFocus(popup);

  if (opts.autofocus !== false) {
    // 延后一拍：等消费方 build 后的内容（含异步图标）落位再取焦点
    window.setTimeout(() => {
      if (!popup.isConnected || closed) return;
      firstFocusable(popup)?.focus();
    }, 30);
  }

  if (grip) attachGripDrag(popup, dim, grip, dismiss);

  return sheet;
}
