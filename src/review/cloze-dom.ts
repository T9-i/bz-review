/* ============================================================
 * bz · 挖空编辑器：DOM 选区 → 纯文本下标（review/cloze-dom.ts）
 *
 * 空位右上角那个编号（1、2、3…）只是给人看的，不属于原文；但它在 DOM 里是
 * 一段真实文字，`textContent` / `Range.toString()` 都会把它算进去。结果就是：
 * 前面已经挖了几个空，后面的选区就整体右移几个字——用户反馈「整行挖空，
 * 开头两个字始终挖不掉」正是这个偏移造成的。
 *
 * 这里只数真正的文字节点：跳过编号，空位里显示的原文照常计入（它本来就是
 * 原文的一部分）。纯 DOM 计算，不碰界面状态，方便单测钉住。
 * ============================================================ */

/** 空位编号的类名（样式里负责上标显示；这里只用来排除） */
const NO_CLS = 'bzrv-wiz-blank-no';

function inNoBadge(node: Node): boolean {
  const el = node.parentElement;
  return !!el?.closest(`.${NO_CLS}`);
}

/** 一段（`<p>`）里真正属于原文的字符数（不含空位编号） */
export function paraTextLength(p: HTMLElement): number {
  let n = 0;
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (inNoBadge(node)) continue;
    n += (node as Text).data.length;
  }
  return n;
}

/**
 * 从段落开头数到 `(boundary, offset)` 有多少个原文字符（不含空位编号）。
 * 边界落在编号里时，按编号前的文字位置算（编号本身不可选）。
 */
export function textOffsetIn(p: HTMLElement, boundary: Node, offset: number): number | null {
  const r = document.createRange();
  r.selectNodeContents(p);
  try {
    r.setEnd(boundary, offset);
  } catch {
    return null;
  }
  let n = 0;
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (inNoBadge(node)) continue;
    if (!r.intersectsNode(node)) continue;
    const t = node as Text;
    const start = r.startContainer === t ? r.startOffset : 0;
    const end = r.endContainer === t ? r.endOffset : t.data.length;
    if (end > start) n += end - start;
  }
  return n;
}
