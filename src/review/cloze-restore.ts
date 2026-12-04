/* ============================================================
 * bz · 更新原文时把旧挖空尽量搬到新题面（review/cloze-restore.ts）
 *
 * 场景（2026-12-04）：卡片来自笔记选段，笔记后来被改过。用户点「更新」重新
 * 制作这张卡时，希望原来的空位还在原处，而不是从头再挖一遍。
 *
 * 这里只做纯换算：旧题面 + 旧空位 + 新题面 → 新空位。默认**不**自动套用，
 * 界面上的按钮点了才走这里（用户口径：默认不还原）。
 *
 * 做法：每个空位取左右各一段上下文，在新题面里找候选窗口，窗口内做字符级
 * 局部对齐（只沿对角线小步走，不用全局 LCS），把空位的起止点投过去。对不上再
 * 用「答案本身 + 左右邻字」确认；仍然定不下来就放弃这个空位——挖空是复习的
 * 核心，宁可少保留一个，也不把答案种到别的字上。
 * ============================================================ */
import { normalizeSpans, type ClozeSpan } from './cloze-edit';

/** 空位左右各取多少字做局部对齐 */
const CONTEXT = 40;
/** 找候选窗口用的锚点长度 */
const ANCHOR = 14;
/** 最多试多少个候选窗口（同一段话在笔记里重复时按距离择优） */
const MAX_CANDIDATES = 24;
/** LCS 表格规模上限：超过就放弃这条路，退回轻量匹配 */
const MAX_CELLS = 40000;
/** 局部对齐至少要对上这么多比例才算数 */
const MIN_SCORE = 0.45;
/** 新空位最长多少字（旧空位本来就有限，涨太多说明对歪了） */
const MAX_NEW_SPAN = 40;

export interface ClozeRestoreInput {
  /** 旧题面（把 {{n}} 填回答案后的完整文本） */
  oldPlain: string;
  /** 旧空位（UTF-16 下标，左闭右开） */
  oldSpans: readonly ClozeSpan[];
  /** 新题面（笔记里重新取到的原文） */
  newPlain: string;
}

export interface ClozeRestoreResult {
  /** 新题面上的空位，按位置升序、互不重叠 */
  spans: ClozeSpan[];
  /** 旧卡上一共几个空位 */
  total: number;
  /** 这次保住了几个（spans.length，等于 total 才是全保住） */
  kept: number;
  /** 其中几个把握不大（只靠答案本身命中、左右邻字对不上），界面要提示用户看一眼 */
  uncertain: number;
}

/** 对齐时允许的最大偏移（字）：再远就不是同一句了，宁可判失败 */
const BAND = 12;

/**
 * 贴着对角线走的字符对齐（不用全局 LCS）。
 *
 * 候选窗口都是按锚点/答案摆好的，正确解就在对角线上；全局 LCS 在「同一句话
 * 出现两次」时会跳到远处那处，把空位种到重复句上。这里允许小的增删改，
 * 但每一步最多偏 BAND 个字，重复句不会再抢走空位。
 */
function alignMap(a: string, b: string): { map: Int32Array; matches: number } {
  const n = a.length;
  const m = b.length;
  const map = new Int32Array(n).fill(-1);
  let matches = 0;
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      map[i] = j;
      matches += 1;
      i += 1;
      j += 1;
      continue;
    }
    let bestDi = -1;
    let bestDj = -1;
    let bestScore = Infinity;
    for (let di = 0; di <= BAND; di += 1) {
      for (let dj = 0; dj <= BAND; dj += 1) {
        if (!di && !dj) continue;
        if (i + di >= n || j + dj >= m) continue;
        if (a[i + di] !== b[j + dj]) continue;
        /* 往后确认 3 个字：只对上 1 个字的重合不算重同步 */
        let k = 0;
        while (k < 3 && i + di + k < n && j + dj + k < m && a[i + di + k] === b[j + dj + k]) k += 1;
        if (k < 2) continue;
        const score = di + dj - k * 0.5;
        if (score < bestScore) {
          bestScore = score;
          bestDi = di;
          bestDj = dj;
        }
      }
    }
    if (bestDi < 0) {
      /* 一小段彻底改了：当成替换，两边一起走，这一段不参与映射 */
      i += 1;
      j += 1;
      continue;
    }
    i += bestDi;
    j += bestDj;
  }
  return { map, matches };
}

function isSpace(ch: string | undefined): boolean {
  return !!ch && /\s/.test(ch);
}

/** 裁掉区间首尾空白（换行也不留） */
function trimEdge(text: string, start: number, end: number): ClozeSpan {
  let s = Math.max(0, Math.min(text.length, start));
  let e = Math.max(s, Math.min(text.length, end));
  while (s < e && isSpace(text[s])) s += 1;
  while (e > s && isSpace(text[e - 1])) e -= 1;
  return { start: s, end: e };
}

/** needle 在 text 里出现的所有位置（最多 cap 个） */
function occurrences(text: string, needle: string, cap = MAX_CANDIDATES): number[] {
  const out: number[] = [];
  if (!needle) return out;
  let at = text.indexOf(needle);
  while (at >= 0 && out.length < cap) {
    out.push(at);
    at = text.indexOf(needle, at + 1);
  }
  return out;
}

/** 候选位置离「按比例该在的地方」有多近（0-1） */
function closeness(pos: number, expected: number, total: number): number {
  const span = Math.max(60, total / 4);
  return 1 - Math.min(1, Math.abs(pos - expected) / span);
}

interface Placed {
  span: ClozeSpan;
  score: number;
  uncertain: boolean;
}

/**
 * 在候选窗口里把旧空位投到新文本上。
 *
 * 返回 null 表示这个窗口对不上；score 是上下文匹配比例，用来在多个候选之间择优。
 */
function mapInWindow(
  ctx: string,
  localStart: number,
  localEnd: number,
  window: string,
): { span: ClozeSpan; score: number } | null {
  if (window.length < ANCHOR) return null;
  if ((ctx.length + 1) * (window.length + 1) > MAX_CELLS) return null;
  const { map, matches } = alignMap(ctx, window);
  const score = matches / ctx.length;

  /* 空位左边最近的对齐点 → 新空位从这里之后开始 */
  let left = -1;
  for (let i = Math.min(localStart, ctx.length) - 1; i >= 0; i -= 1) {
    if (map[i] >= 0) {
      left = map[i];
      break;
    }
  }
  /* 空位右边最近的对齐点 → 新空位到这里之前结束 */
  let right = -1;
  for (let i = Math.max(localEnd, 0); i < ctx.length; i += 1) {
    if (map[i] >= 0) {
      right = map[i];
      break;
    }
  }
  if (left < 0 || right < 0 || right <= left) return null;
  let start = left + 1;
  let end = right;
  /* 对齐会把「空位前后新插入的字」也算进空位（左边锚点和答案之间多了词）。
     旧答案若完整出现在这段里，收窄到答案本身——挖掉的是那个词，不是整串。 */
  const answer = ctx.slice(localStart, localEnd);
  if (answer) {
    const inner = window.indexOf(answer, start);
    if (inner >= 0 && inner + answer.length <= end && end - start > answer.length) {
      start = inner;
      end = inner + answer.length;
    }
  }
  return { span: { start, end }, score };
}

/** 旧空位 → 新空位（主流程） */
export function restoreClozeSpans(input: ClozeRestoreInput): ClozeRestoreResult {
  const oldPlain = String(input.oldPlain ?? '');
  const newPlain = String(input.newPlain ?? '');
  const oldSpans = normalizeSpans(oldPlain, input.oldSpans ?? []);
  const total = oldSpans.length;
  if (!total) return { spans: [], total: 0, kept: 0, uncertain: 0 };
  if (!newPlain) return { spans: [], total, kept: 0, uncertain: 0 };
  /* 一个字都没改：原样搬过去 */
  if (oldPlain === newPlain) return { spans: oldSpans.map((s) => ({ ...s })), total, kept: total, uncertain: 0 };

  const out: ClozeSpan[] = [];
  let uncertain = 0;
  let prevEnd = 0;

  for (const old of oldSpans) {
    const len = old.end - old.start;
    const answer = oldPlain.slice(old.start, old.end);
    const expected = oldPlain.length
      ? Math.round((old.start / oldPlain.length) * newPlain.length)
      : 0;

    const ctxStart = Math.max(0, old.start - CONTEXT);
    const ctxEnd = Math.min(oldPlain.length, old.end + CONTEXT);
    const ctx = oldPlain.slice(ctxStart, ctxEnd);
    const localStart = old.start - ctxStart;
    const localEnd = old.end - ctxStart;

    /* 候选窗口：左锚点、右锚点、答案本身、按比例估的位置各给一批 */
    const starts = new Set<number>();
    const add = (n: number): void => {
      const at = Math.max(0, Math.min(Math.max(0, newPlain.length - 1), Math.round(n)));
      starts.add(at);
    };
    const leftAnchor = ctx.slice(0, ANCHOR);
    const rightAnchor = ctx.slice(Math.max(0, ctx.length - ANCHOR));
    for (const at of occurrences(newPlain, leftAnchor)) add(at);
    for (const at of occurrences(newPlain, rightAnchor)) add(at - (ctx.length - rightAnchor.length));
    for (const at of occurrences(newPlain, answer)) add(at - localStart);
    add(expected - localStart);

    let best: Placed | null = null;
    for (const start of starts) {
      const window = newPlain.slice(start, start + ctx.length + 30);
      const mapped = mapInWindow(ctx, localStart, localEnd, window);
      if (!mapped || mapped.score < MIN_SCORE) continue;
      const span = trimEdge(window, mapped.span.start, mapped.span.end);
      if (span.end <= span.start) continue;
      const grew = (span.end - span.start) / Math.max(1, len);
      /* 答案被删掉时，投影会从左边锚点一路吃到右边锚点，把中间整段吞进空位。
         只允许小幅变长（+4 字）；再长就当这个空位没保住，交给用户重挖。 */
      if (span.end - span.start > len + 4 || grew > 3 || span.end - span.start > MAX_NEW_SPAN) continue;
      /* 窗口内角度 + 离预期位置的距离：同一句话出现多次时不至于跳到远处 */
      const finalScore = mapped.score + 0.25 * closeness(start, expected - localStart, newPlain.length);
      const absolute = { start: span.start + start, end: span.end + start };
      if (!best || finalScore > best.score) {
        best = { span: absolute, score: finalScore, uncertain: false };
      }
    }
    /* 局部对齐没成：答案本身还在的话，按上下文挑一处最近的 */
    if (!best) {
      const hits = occurrences(newPlain, answer);
      for (const at of hits) {
        if (at < prevEnd) continue;
        const near = 0.25 * closeness(at, expected, newPlain.length);
        const rightOk = newPlain.slice(at + answer.length, at + answer.length + 4)
          === oldPlain.slice(old.end, old.end + 4);
        const leftOk = newPlain.slice(Math.max(0, at - 4), at)
          === oldPlain.slice(Math.max(0, old.start - 4), old.start);
        const score = near + (rightOk ? 0.15 : 0) + (leftOk ? 0.15 : 0);
        if (!best || score > best.score) {
          best = { span: { start: at, end: at + answer.length }, score, uncertain: !rightOk && !leftOk };
        }
      }
    }
    /* 两样都不成：这个空位就放弃，让用户自己补。宁可少一个，也不把
       答案种到别的字上——错的空位比没有更糟。 */
    if (!best) continue;

    /* 空位必须按顺序、不能叠在一起 */
    let start = Math.max(best.span.start, prevEnd);
    let end = Math.max(best.span.end, start + 1);
    if (start >= newPlain.length) continue;
    end = Math.min(end, newPlain.length);
    const span = trimEdge(newPlain, start, end);
    if (span.end <= span.start) continue;
    out.push(span);
    prevEnd = span.end;
    if (best.uncertain) uncertain += 1;
  }

  return { spans: out, total, kept: out.length, uncertain };
}
