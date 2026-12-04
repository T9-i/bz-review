/**
 * 域内统一日期显示（P28）。
 *
 * 体检报告：队列「12月3日」、预测「2026-12-04」、备份「2026-12-03 … UTC」三套并存。
 * 拍板：界面正文统一**本地**格式（中文「12月4日」、英文「Dec 4」），跨年才补年份；
 * 文件名 / 导出文本继续用 ISO（那是机器口径，不动）。
 *
 * 只做显示，不做解析兜底：认不出的输入原样返回，屏幕不许出现 NaN。
 */
import { locale, localeTag } from '../i18n/strings';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 拆 'YYYY-MM-DD'（可带时间后缀）；认不出返回 null */
function splitDay(raw: string): { y: number; m: number; d: number } | null {
  const hit = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!hit) return null;
  const y = Number(hit[1]);
  const m = Number(hit[2]);
  const d = Number(hit[3]);
  if (!y || !m || !d) return null;
  return { y, m, d };
}

/** 日期主体：同年省年份、跨年补年份（中文 M月D日 / 英文 Dec 4） */
function dayText(y: number, m: number, d: number, now: Date): string {
  const crossYear = y !== now.getFullYear();
  if (locale() === 'zh') {
    return crossYear ? `${y}年${m}月${d}日` : `${m}月${d}日`;
  }
  const date = new Date(y, m - 1, d);
  const fmt = new Intl.DateTimeFormat(localeTag(), crossYear
    ? { year: 'numeric', month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric' });
  return fmt.format(date);
}

/** 'YYYY-MM-DD' → 本地「12月4日」/「Dec 4」；跨年补年份。认不出原样返回。 */
export function formatLocalDay(day: string, now: Date = new Date()): string {
  const p = splitDay(String(day ?? ''));
  return p ? dayText(p.y, p.m, p.d, now) : String(day ?? '');
}

/**
 * 时间戳 / Date / 日期串 → 本地「12月4日」/「Dec 4」；跨年补年份。
 *
 * P28 的第四个入口：队列日期、管理菜单到期行、归档页「完成于」、改期通知原来各写
 * 一套 `toLocaleDateString()`（其中两处跟系统 locale、两处跟 localeTag），中文系统 +
 * 英文界面会混出「2026/12/4」「Dec 4」两种写法。这里统一走 dayText。
 *
 * 兜底：非有限值（null / '' / 'abc' / Invalid Date）返回空串——屏幕不许出现
 * 「NaN月NaN日」或「Invalid Date」。
 *
 * 纯日期串（只有 `YYYY-MM-DD`）先按本地日拆，**不走 `new Date()`**——它会把纯日期
 * 按 UTC 解析，西半球会差一天；带时间的时间戳 / ISO 串则交给 `new Date()` 取本地日
 * （与原来 `new Date(x).toLocaleDateString()` 的口径一致）。
 */
export function formatLocalDayOf(
  value: string | number | Date | null | undefined,
  now: Date = new Date(),
): string {
  if (typeof value === 'string') {
    const raw = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const p = splitDay(raw);
      if (p) return dayText(p.y, p.m, p.d, now);
    }
  }
  const date = value instanceof Date ? value : new Date(value ?? '');
  if (!Number.isFinite(date.getTime())) return '';
  return dayText(date.getFullYear(), date.getMonth() + 1, date.getDate(), now);
}

/** 时间点 → 本地「12月4日 01:46:05」/「Dec 4 01:46:05」；跨年补年份。认不出返回空串/原串。 */
export function formatLocalDateTime(value: string | number | Date, now: Date = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return typeof value === 'string' ? value : '';
  const day = dayText(date.getFullYear(), date.getMonth() + 1, date.getDate(), now);
  return `${day} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/**
 * 备份文件名里的 UTC 戳 'YYYYMMDD-HHMMSS' → 本地时间显示。
 * 文件名 / 导出文本仍用 UTC（排序键不动），这里只管给人看的那一行。认不出原样返回。
 */
export function formatUtcStampLocal(stamp: string, now: Date = new Date()): string {
  const hit = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(String(stamp ?? ''));
  if (!hit) return String(stamp ?? '');
  const ms = Date.UTC(
    Number(hit[1]),
    Number(hit[2]) - 1,
    Number(hit[3]),
    Number(hit[4]),
    Number(hit[5]),
    Number(hit[6]),
  );
  return formatLocalDateTime(ms, now);
}
