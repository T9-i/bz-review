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
 * 不过滤 → 所有文件都能选，选完按内容 + 后缀复核；选错给一句明确的格式说明，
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

/** ZIP 的三种合法开头：普通条目、空归档、跨盘续写。 */
export function looksLikeZip(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  const a = bytes[2];
  const b = bytes[3];
  return (a === 0x03 && b === 0x04) || (a === 0x05 && b === 0x06) || (a === 0x07 && b === 0x08);
}

/** Anki「笔记纯文本」导出一定带 `#separator:` / `#html:` 这类表头。 */
export function looksLikeAnkiText(raw: string): boolean {
  return /^#(separator|html|tags column|notetype column|deck column|columns):/im.test(
    raw.slice(0, 4096).replace(/^\uFEFF/, ''),
  );
}

/**
 * 不只信后缀：Mac / 浏览器下载偶尔会把文件弄成 `.zip`、`.apkg.zip` 或
 * 大小写异常的名字。只要内容像 Anki 包/文本，就按对应链路继续读；
 * 真正的格式错误留给下层给具体原因，而不是在这里笼统说「不是 Anki」。
 */
export function sniffAnkiPick(name: string, bytes: Uint8Array): AnkiPickKind {
  const byName = ankiPickKind(name);
  if (byName !== 'unsupported') return byName;
  if (looksLikeZip(bytes)) return 'package';
  const raw = new TextDecoder().decode(bytes.subarray(0, 4096));
  return looksLikeAnkiText(raw) ? 'text' : 'unsupported';
}
