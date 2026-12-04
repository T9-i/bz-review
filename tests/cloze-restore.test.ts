import { describe, expect, it } from 'vitest';
import { restoreClozeSpans } from '../src/review/cloze-restore';

/** 按文字找区间，测试里比手数下标稳 */
function spanOf(text: string, part: string): { start: number; end: number } {
  const start = text.indexOf(part);
  if (start < 0) throw new Error(`找不到：${part}`);
  return { start, end: start + part.length };
}

describe('restoreClozeSpans', () => {
  it('原文没改：空位原样保留', () => {
    const oldPlain = '短时记忆的容量约为七个组块，长时记忆几乎无限。';
    const oldSpans = [spanOf(oldPlain, '七个组块'), spanOf(oldPlain, '长时记忆')];
    const res = restoreClozeSpans({ oldPlain, oldSpans, newPlain: oldPlain });
    expect(res.spans).toEqual(oldSpans);
    expect(res.kept).toBe(2);
    expect(res.total).toBe(2);
    expect(res.uncertain).toBe(0);
  });

  it('前面加了一句：空位跟着整体后移，答案不变', () => {
    const oldPlain = '短时记忆的容量约为七个组块，长时记忆几乎无限。';
    const parts = ['七个组块', '长时记忆'];
    const oldSpans = parts.map((p) => spanOf(oldPlain, p));
    const newPlain = `研究表明，${oldPlain}`;
    const res = restoreClozeSpans({ oldPlain, oldSpans, newPlain });
    expect(res.kept).toBe(2);
    expect(res.spans.map((s) => newPlain.slice(s.start, s.end))).toEqual(parts);
  });

  it('空位里的字改了：仍按上下文把位置对上', () => {
    const oldPlain = '短时记忆的容量约为七个组块，长时记忆几乎无限。';
    const oldSpans = [spanOf(oldPlain, '七个组块')];
    const newPlain = '短时记忆的容量约为六个组块左右，长时记忆几乎无限。';
    const res = restoreClozeSpans({ oldPlain, oldSpans, newPlain });
    expect(res.kept).toBe(1);
    expect(newPlain.slice(res.spans[0].start, res.spans[0].end)).toBe('六个组块左右');
  });

  it('空位那句话被整句删掉：宁可放弃，也不乱种', () => {
    const oldPlain = '短时记忆的容量约为七个组块。长时记忆几乎无限。';
    const oldSpans = [spanOf(oldPlain, '七个组块')];
    const newPlain = '长时记忆几乎无限。';
    const res = restoreClozeSpans({ oldPlain, oldSpans, newPlain });
    expect(res.kept).toBe(0);
    expect(res.spans).toEqual([]);
    expect(res.total).toBe(1);
  });

  it('两个空位：按顺序落位，不重叠', () => {
    const oldPlain = '工作记忆容量有限，需要通过组块来突破；长时记忆则几乎无限。';
    const oldSpans = [spanOf(oldPlain, '组块'), spanOf(oldPlain, '长时记忆')];
    const newPlain = '工作记忆的容量很有限，需要借助组块来突破；而长时记忆则几乎没有上限。';
    const res = restoreClozeSpans({ oldPlain, oldSpans, newPlain });
    expect(res.kept).toBe(2);
    expect(res.spans[0].end).toBeLessThanOrEqual(res.spans[1].start);
    expect(newPlain.slice(res.spans[0].start, res.spans[0].end)).toBe('组块');
    expect(newPlain.slice(res.spans[1].start, res.spans[1].end)).toBe('长时记忆');
  });

  it('同一句话在笔记里重复：落在完整答案上，不把半个词挖掉', () => {
    const sentence = '短时记忆的容量约为七个组块。';
    const oldPlain = `第一段：${sentence}`;
    const oldSpans = [spanOf(oldPlain, '七个组块')];
    const newPlain = `${sentence}中间加了一段新内容。${sentence}`;
    const res = restoreClozeSpans({ oldPlain, oldSpans, newPlain });
    expect(res.kept).toBe(1);
    expect(newPlain.slice(res.spans[0].start, res.spans[0].end)).toBe('七个组块');
  });

  it('答案整段被换掉：不把两个锚点之间的正文吞成一个长空位', () => {
    const oldPlain = '短时记忆的容量约为七个组块，超过就需要借助组块来突破；长时记忆几乎无限。';
    const firstAt = oldPlain.indexOf('七个组块');
    const secondAt = oldPlain.indexOf('组块', firstAt + 4);
    const oldSpans = [
      { start: firstAt, end: firstAt + 4 },
      { start: secondAt, end: secondAt + 2 },
    ];
    const newPlain = '短时记忆很有限，需要借助组块来突破；长时记忆几乎无限。';
    const res = restoreClozeSpans({ oldPlain, oldSpans, newPlain });
    expect(res.total).toBe(2);
    expect(res.kept).toBe(1);
    expect(newPlain.slice(res.spans[0].start, res.spans[0].end)).toBe('组块');
  });

  it('两个空位只找得回一个：保住的那个照常落位，另一个放弃', () => {
    const oldPlain = '短时记忆的容量约为七个组块。长时记忆几乎无限，但提取需要线索。';
    const oldSpans = [spanOf(oldPlain, '七个组块'), spanOf(oldPlain, '线索')];
    const newPlain = '长时记忆几乎无限，但提取需要线索。';
    const res = restoreClozeSpans({ oldPlain, oldSpans, newPlain });
    expect(res.total).toBe(2);
    expect(res.kept).toBe(1);
    expect(newPlain.slice(res.spans[0].start, res.spans[0].end)).toBe('线索');
  });

  it('新原文完全换了内容：不硬凑空位', () => {
    const oldPlain = '短时记忆的容量约为七个组块。';
    const oldSpans = [spanOf(oldPlain, '七个组块')];
    const newPlain = '今天下午去河边走了很久，回来路上买了点水果。';
    const res = restoreClozeSpans({ oldPlain, oldSpans, newPlain });
    expect(res.kept).toBe(0);
    expect(res.spans).toEqual([]);
  });

  it('空题面 / 空区间：不报错，返回 0', () => {
    expect(restoreClozeSpans({ oldPlain: '', oldSpans: [], newPlain: '' }).kept).toBe(0);
    expect(restoreClozeSpans({ oldPlain: 'abc', oldSpans: [], newPlain: 'abcd' }).kept).toBe(0);
  });
});
