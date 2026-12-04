/* ============================================================
 * bz · 笔记改过之后，重新找回卡片当初选的那段原文（review/source-relocate.ts）
 *
 * 卡片上存的是加入复习那一刻的原文，出处只记了「路径 + 字符范围」。笔记一旦
 * 被编辑，from/to 就漂了；按偏移硬切会切到别的句子。所以更新前先拿旧原文
 * 去新笔记里定位：
 *   1. 原文还在 → 直接用（出现多次就取离原偏移最近的一处）；
 *   2. 原文就是整篇笔记（长文卡）→ 整篇重新取；
 *   3. 原文被改过 → 用首尾锚点找候选窗口，按二元组重合度择优。
 * 还是找不到就返回 null，让界面明说「没定位到」，不拿错句子糊弄。
 *
 * 纯函数，零 IO、零 DOM；读文件在 source-update.ts。
 * ============================================================ */

export interface RelocatedSource {
  /** 新笔记里对应的那段文字 */
  text: string;
  /** 在笔记里的起止偏移（左闭右开） */
  from: number;
  to: number;
  /** true = 原文一字不差还在，false = 模糊找回的 */
  exact: boolean;
  /** 0-1，模糊匹配的重合度；精确命中为 1 */
  score: number;
}

const MAX_HITS = 40;
const HEAD = 24;

function occurrences(text: string, needle: string, cap = MAX_HITS): number[] {
  const out: number[] = [];
  if (!needle) return out;
  let at = text.indexOf(needle);
  while (at >= 0 && out.length < cap) {
    out.push(at);
    at = text.indexOf(needle, at + 1);
  }
  return out;
}

function nearest(list: readonly number[], target: number): number {
  let best = list[0] ?? 0;
  let gap = Math.abs(best - target);
  for (const n of list) {
    const d = Math.abs(n - target);
    if (d < gap) {
      best = n;
      gap = d;
    }
  }
  return best;
}

function trimEdge(text: string, start: number, end: number): { start: number; end: number } {
  let s = Math.max(0, Math.min(text.length, start));
  let e = Math.max(s, Math.min(text.length, end));
  while (s < e && /\s/.test(text[s])) s += 1;
  while (e > s && /\s/.test(text[e - 1])) e -= 1;
  return { start: s, end: e };
}

/** 二元组重合度（去掉空白后比较）：笔记改了标点 / 断行也不至于归零 */
export function bigramScore(a: string, b: string): number {
  const norm = (s: string): string => String(s ?? '').replace(/\s+/g, '');
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return x === y ? 1 : 0;
  const bag = new Map<string, number>();
  for (let i = 0; i < x.length - 1; i += 1) {
    const g = x.slice(i, i + 2);
    bag.set(g, (bag.get(g) ?? 0) + 1);
  }
  let hit = 0;
  for (let i = 0; i < y.length - 1; i += 1) {
    const g = y.slice(i, i + 2);
    const left = bag.get(g) ?? 0;
    if (left > 0) {
      hit += 1;
      bag.set(g, left - 1);
    }
  }
  return (2 * hit) / (x.length - 1 + (y.length - 1));
}

/** 把模糊窗口扩到句子边界：选段通常是一句话，别切在句子中间 */
function expandToSentence(note: string, start: number, end: number): { start: number; end: number } {
  const stop = /[。！？!?；;\n]/;
  let to = end;
  const cap = Math.min(note.length, end + 60);
  while (to < cap && !stop.test(note[to])) to += 1;
  if (to < note.length && stop.test(note[to])) to += 1;
  /* 起点已经在句子中间时不回头找句首：锚点命中处就是旧原文的开头，回头会多吃一句 */
  return trimEdge(note, start, to);
}

/** 旧原文是正文（不以标题开头）时，模糊窗口别把 Markdown 标题带进来 */
function skipLeadingHeading(note: string, start: number, end: number): number {
  let s = start;
  for (let guard = 0; guard < 24 && s < end; guard += 1) {
    const nl = note.indexOf('\n', s);
    const lineEnd = nl < 0 || nl > end ? end : nl;
    const line = note.slice(s, lineEnd);
    if (!line.trim() || /^#{1,6}\s/.test(line)) {
      s = lineEnd >= end ? end : lineEnd + 1;
      continue;
    }
    break;
  }
  return s;
}

/**
 * 在新笔记里重新定位旧原文。
 *
 * @param noteText 笔记当前全文
 * @param oldText  卡片上存着的原文
 * @param nearFrom 上次记下的起始偏移（同一段出现多次时用来择优）
 */
export function relocateSourceText(noteText: string, oldText: string, nearFrom = 0): RelocatedSource | null {
  const note = String(noteText ?? '');
  const old = String(oldText ?? '');
  if (!note.trim() || !old.trim()) return null;

  /* 1. 就是整篇笔记（长文卡）：整篇重新取。要放在精确命中之前——
        整篇卡在笔记末尾补了一句时，旧全文仍是新笔记的子串，不能只取回旧的那截。 */
  if (old.length >= 400 && old.length >= note.length * 0.5) {
    const score = bigramScore(old, note);
    if (score >= 0.5) {
      const body = trimEdge(note, 0, note.length);
      return { text: note.slice(body.start, body.end), from: body.start, to: body.end, exact: false, score };
    }
  }

  /* 2. 原文一字未改：出现多次取离原位置最近的一处 */
  const exact = occurrences(note, old);
  if (exact.length) {
    const at = nearest(exact, Math.max(0, Math.round(Number(nearFrom) || 0)));
    return { text: old, from: at, to: at + old.length, exact: true, score: 1 };
  }

  const near = Math.max(0, Math.round(Number(nearFrom) || 0));

  /* 3. 模糊找回：首尾锚点给候选窗口，按重合度择优 */
  const head = old.slice(0, HEAD);
  const tail = old.slice(Math.max(0, old.length - HEAD));
  const starts = new Set<number>();
  const push = (n: number): void => {
    const at = Math.max(0, Math.min(Math.max(0, note.length - 1), Math.round(n)));
    starts.add(at);
  };
  for (const at of occurrences(note, head)) push(at);
  for (const at of occurrences(note, tail)) push(at - (old.length - tail.length));
  push(0);
  push(near);

  let best: RelocatedSource | null = null;
  const length = Math.max(1, old.length);
  for (const start of starts) {
    const window = note.slice(start, Math.min(note.length, start + length));
    if (!window.trim()) continue;
    const score = bigramScore(old, window);
    /* 长度差太多（比如只对上开头一句）不算 */
    const ratio = Math.min(window.length, length) / Math.max(window.length, length);
    const finalScore = score * (0.6 + 0.4 * ratio);
    if (!best || finalScore > best.score) {
      const lines = expandToSentence(note, start, Math.min(note.length, start + length));
      /* 旧原文本身是标题才保留标题；否则跳过窗口开头的标题与空行 */
      const from = /^#{1,6}\s/.test(old.trim()) ? lines.start : skipLeadingHeading(note, lines.start, lines.end);
      if (from >= lines.end) continue;
      best = {
        text: note.slice(from, lines.end),
        from,
        to: lines.end,
        exact: false,
        score: finalScore,
      };
    }
  }
  return best && best.score >= 0.5 ? best : null;
}
