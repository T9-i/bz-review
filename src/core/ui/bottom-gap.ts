/* ============================================================
 * bz 共享层 · 面板底部让位（src/core/ui/bottom-gap.ts）
 *
 * 手机底部导航栏（`.mobile-navbar`）和桌面状态栏（`.status-bar`）都是
 * `position: fixed` 浮在内容上：面板伸到屏幕底时，最后一行会被它们压住。
 * 以前 CSS 写死「56px + 安全区」再在面板上垫 92px，等于让了两遍；
 * Android 没有 32px 安全区，底部就空出一大截（2026-12-02 用户截图）。
 *
 * 这里不改几何常量，直接量「面板底边 − 浮层顶边」的重叠：浮层不在、
 * 面板没伸到浮层下面、或量到异常值时都返回 0，绝不凭空挖白。
 * 量到的值写进面板根的 `--bzrv-bottom-gap`，面板壳只消费这一次。
 * ============================================================ */

/** 写进面板根的 CSS 变量名（components.css 的 .bzrv-panel-frame 消费） */
export const BOTTOM_GAP_VAR = '--bzrv-bottom-gap';

/** 写进 :root 的底部浮层总高（移动端评级条等「自身很矮」的浮层用，避免自我反馈） */
export const CHROME_BOTTOM_VAR = '--bzrv-chrome-bottom';

/** 让位上限：再大的浮层也不该吃掉整页（异常值兜底） */
export const MAX_BOTTOM_GAP = 160;

/**
 * 底部浮层从视口底往上占的高度（导航栏顶边 → 视口底）。
 * 与 chromeBottomOverlap 的区别：不拿「浮层自己的底边」量，避免浮动条被自己的
 * bottom 值推着来回跳。纯函数，供单测。
 */
export function chromeBottomInset(
  viewHeight: number | null | undefined,
  barTop: number | null | undefined,
  cap = MAX_BOTTOM_GAP,
): number {
  if (viewHeight == null || barTop == null) return 0;
  if (!Number.isFinite(viewHeight) || !Number.isFinite(barTop)) return 0;
  const inset = Math.round(viewHeight - barTop);
  if (inset <= 0) return 0;
  return Math.min(inset, cap);
}

/**
 * 面板底边与浮层顶边的重叠像素（四舍五入）。
 * 纯函数，便于单测；DOM 侧调用见 `syncBottomGap`。
 */
export function chromeBottomOverlap(
  paneBottom: number | null | undefined,
  barTop: number | null | undefined,
  cap = MAX_BOTTOM_GAP,
): number {
  if (paneBottom == null || barTop == null) return 0;
  if (!Number.isFinite(paneBottom) || !Number.isFinite(barTop)) return 0;
  const overlap = Math.round(paneBottom - barTop);
  if (overlap <= 0) return 0;
  return Math.min(overlap, cap);
}

/** 取固定浮层里最靠上的顶边；两条都在时（iPad 带状态栏）也只算一次。 */
function fixedBarTop(): number | null {
  if (typeof document === 'undefined') return null;
  let top = Number.POSITIVE_INFINITY;
  for (const selector of ['.mobile-navbar', '.status-bar']) {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    /* 沉浸/隐藏时高度是 0、或元素不在视口里 → 不让位 */
    if (rect.height <= 0 || rect.top <= 0) continue;
    top = Math.min(top, rect.top);
  }
  return Number.isFinite(top) ? top : null;
}

/**
 * 同步单个面板根的 `--bzrv-bottom-gap`。
 * 面板未挂载、隐藏（高度 0）时移除变量并返回 0。
 */
export function syncBottomGap(root: HTMLElement | null | undefined, cap = MAX_BOTTOM_GAP): number {
  if (!root || !root.isConnected) return 0;
  const rect = root.getBoundingClientRect();
  if (rect.height <= 0) {
    root.style.removeProperty(BOTTOM_GAP_VAR);
    return 0;
  }
  const gap = chromeBottomOverlap(rect.bottom, fixedBarTop(), cap);
  if (gap > 0) root.style.setProperty(BOTTOM_GAP_VAR, `${gap}px`);
  else root.style.removeProperty(BOTTOM_GAP_VAR);
  return gap;
}

/** 同步页面上所有面板壳（开关面板、旋屏、键盘收放后各调一次）。 */
export function syncAllBottomGaps(cap = MAX_BOTTOM_GAP): void {
  if (typeof document === 'undefined') return;
  document.querySelectorAll<HTMLElement>('.bzrv-panel-frame').forEach((el) => {
    syncBottomGap(el, cap);
  });
}

/**
 * 同步 :root 的「底部浮层总高」：移动端浮动评级条这类矮条子用。
 * 数值只由导航栏顶边与视口高决定，不读条子自身位置，故不会自我反馈。
 */
export function syncChromeBottomInset(cap = MAX_BOTTOM_GAP): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const inset = chromeBottomInset(window.innerHeight, fixedBarTop(), cap);
  if (inset > 0) document.documentElement.style.setProperty(CHROME_BOTTOM_VAR, `${inset}px`);
  else document.documentElement.style.removeProperty(CHROME_BOTTOM_VAR);
}
