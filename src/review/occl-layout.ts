/**
 * 图片遮挡创建画布的几何计算（纯函数，便于单测）
 *
 * 创建面板在手机上只有一个可视窗口，长图可能有十几屏高。新增遮挡如果继续用
 * 固定的 18% / 30% 和 24×14，长图上 14% 高度就是大半屏，位置也可能落在当前
 * 屏幕外。这里按「画布与滚动容器的交集」算默认块：落在当前看到的中心，尺寸
 * 取可见范围的固定比例，再换算成整图百分比（与复习渲染同一套坐标）。
 */

export interface OcclBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OcclRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 默认块宽高占整图百分比的上下限：短图别太小，长图别一下盖掉大半屏 */
const MIN_W = 8;
const MAX_W = 30;
const MIN_H = 3;
const MAX_H = 20;

/** 画布与可视窗口的交集；完全看不到画布时返回 null */
function overlap(canvas: OcclRect, view: OcclRect): OcclRect | null {
  const left = Math.max(canvas.left, view.left);
  const right = Math.min(canvas.left + canvas.width, view.left + view.width);
  const top = Math.max(canvas.top, view.top);
  const bottom = Math.min(canvas.top + canvas.height, view.top + view.height);
  if (right <= left || bottom <= top) return null;
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * 默认块尺寸（整图百分比）：可见范围的 45% 宽、28% 高。
 * 手机上 390 宽、可视高约 480 时，落出来约 96×145px；长图也保持这个手感。
 */
export function defaultRegionSize(canvas: OcclRect, view: OcclRect): { w: number; h: number } {
  const vis = overlap(canvas, view);
  const vw = vis ? vis.width : Math.min(canvas.width, view.width);
  const vh = vis ? vis.height : Math.min(canvas.height, view.height);
  const w = clamp((vw * 0.45) / Math.max(1, canvas.width) * 100, MIN_W, MAX_W);
  const h = clamp((vh * 0.28) / Math.max(1, canvas.height) * 100, MIN_H, MAX_H);
  return { w: round(w), h: round(h) };
}

/** 可见区域中心（整图百分比）；画布完全不在窗口里时退回 50/40 */
export function visibleCenter(canvas: OcclRect, view: OcclRect): { x: number; y: number } {
  const vis = overlap(canvas, view);
  if (!vis) return { x: 50, y: 40 };
  return {
    x: clamp((vis.left + vis.width / 2 - canvas.left) / Math.max(1, canvas.width) * 100, 0, 100),
    y: clamp((vis.top + vis.height / 2 - canvas.top) / Math.max(1, canvas.height) * 100, 0, 100),
  };
}

/** 当前可见中心放一块默认大小的遮挡 */
export function regionAtViewport(canvas: OcclRect, view: OcclRect): OcclBox {
  const center = visibleCenter(canvas, view);
  return placeAt(center.x, center.y, canvas, view);
}

/** 在画布某个百分比位置放一块默认大小的遮挡（画框模式下点一下加块用） */
export function regionAtPoint(canvas: OcclRect, view: OcclRect, cx: number, cy: number): OcclBox {
  return placeAt(cx, cy, canvas, view);
}

export type OcclHandle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

/**
 * 按把手缩放：不设「最块不能小于多少」的体验限制，只留 0.06% 防止零宽/零高；
 * 四角同时改位置和尺寸，四条边只改一条边。结果始终夹在画布 0–100 内。
 */
export function resizeOcclBox(origin: OcclBox, handle: OcclHandle, dx: number, dy: number): OcclBox {
  const min = 0.06;
  const right = origin.x + origin.w;
  const bottom = origin.y + origin.h;
  let x = origin.x;
  let y = origin.y;
  let w = origin.w;
  let h = origin.h;
  if (handle.includes('e')) w = clamp(origin.w + dx, min, 100 - origin.x);
  if (handle.includes('s')) h = clamp(origin.h + dy, min, 100 - origin.y);
  if (handle.includes('w')) {
    x = clamp(origin.x + dx, 0, right - min);
    w = right - x;
  }
  if (handle.includes('n')) {
    y = clamp(origin.y + dy, 0, bottom - min);
    h = bottom - y;
  }
  return { x: round(x), y: round(y), w: round(w), h: round(h) };
}

function placeAt(cx: number, cy: number, canvas: OcclRect, view: OcclRect): OcclBox {
  const { w, h } = defaultRegionSize(canvas, view);
  return {
    x: round(clamp(cx - w / 2, 0, Math.max(0, 100 - w))),
    y: round(clamp(cy - h / 2, 0, Math.max(0, 100 - h))),
    w,
    h,
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
