/* ============================================================
 * bz · Anki 选文件口径（review/anki-file.ts，2026-12-03）
 *
 * 只认三种后缀：
 *   · .apkg / .colpkg —— 打包牌组，整包读；
 *   · .txt —— Anki「笔记纯文本」导出。
 * .csv / .tsv 是通用表格格式，不是 Anki 的导出格式，不在这条入口里列。
 *
 * **故意不设 accept 过滤器**：Windows 的文件对话框会把不认识的扩展名从
 * 过滤器里丢掉，.apkg 明明在文件夹里却看不见（2026-12-03 用户实测）。
 * 不过滤 → 所有文件都能选，选完按后缀复核；选错给一句明确的格式说明，
 * 比「文件凭空消失」好排查。
 * ============================================================ */

/** 空串 = 不过滤。保留常量是为了让「为什么不做过滤」只有一个出处。 */
export const ANKI_ACCEPT = '';

export type AnkiPickKind = 'package' | 'text' | 'unsupported';

export function ankiPickKind(name: string): AnkiPickKind {
  const lower = (name || '').toLowerCase();
  if (lower.endsWith('.apkg') || lower.endsWith('.colpkg')) return 'package';
  if (lower.endsWith('.txt')) return 'text';
  return 'unsupported';
}
