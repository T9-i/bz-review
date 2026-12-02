/**
 * 受控 HTML 装载：DOMParser 解析后逐节点 importNode 装入。
 *
 * 解析规则与 innerHTML 赋值同源，但不直接写 innerHTML/outerHTML，
 * 供管理页弹窗、抽屉等需要整段替换的界面共用。
 */
export function setMarkup(el: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  el.replaceChildren(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
}

/** 追加一段受控 HTML；与 setMarkup 同一套解析。 */
export function appendMarkup(el: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  el.append(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
}
