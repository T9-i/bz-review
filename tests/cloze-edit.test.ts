import { describe, expect, it } from 'vitest';
import {
  addSpan,
  clozeToRanges,
  MAX_SPAN,
  MIN_VISIBLE,
  rangesToCloze,
  remapClozeToText,
  removeRangeFromSpans,
  removeSpan,
  visibleLength,
} from '../src/review/cloze-edit';

describe('clozeToRanges：{{n}} 标记 ↔ 纯文本 + 区间', () => {
  it('一个空位：还原成纯文本并把区间指回原处', () => {
    const r = clozeToRanges('婚姻像{{1}}。「围城」', ['一座城']);
    expect(r.plain).toBe('婚姻像一座城。「围城」');
    expect(r.spans).toEqual([{ start: 3, end: 6 }]);
  });

  it('多个空位按编号顺序还原', () => {
    const r = clozeToRanges('{{1}}像{{2}}。', ['婚姻', '一座城']);
    expect(r.plain).toBe('婚姻像一座城。');
    expect(r.spans).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 6 },
    ]);
  });

  it('编号不连续 / 与答案数量不符时不猜：原样保留文字、区间全空', () => {
    const r = clozeToRanges('前{{2}}后', ['甲']);
    expect(r.plain).toBe('前后');
    expect(r.spans).toEqual([]);
  });

  it('没有标记就当没有空位', () => {
    const r = clozeToRanges('一段普通原文', []);
    expect(r.plain).toBe('一段普通原文');
    expect(r.spans).toEqual([]);
  });
});

describe('rangesToCloze：区间 → {{n}} 标记', () => {
  it('与 clozeToRanges 互逆', () => {
    const model = clozeToRanges('婚姻像{{1}}，{{2}}。', ['一座城', '外面的人想进去']);
    const back = rangesToCloze(model.plain, model.spans);
    expect(back.text).toBe('婚姻像{{1}}，{{2}}。');
    expect(back.blanks).toEqual(['一座城', '外面的人想进去']);
  });

  it('区间乱序也按位置重排，编号从 1 起连续', () => {
    const out = rangesToCloze('甲乙丙', [
      { start: 2, end: 3 },
      { start: 0, end: 1 },
    ]);
    expect(out.text).toBe('{{1}}乙{{2}}');
    expect(out.blanks).toEqual(['甲', '丙']);
  });

  it('越界 / 空区间被丢掉', () => {
    const out = rangesToCloze('甲乙丙', [
      { start: -3, end: 1 },
      { start: 1, end: 1 },
      { start: 2, end: 99 },
    ]);
    expect(out.text).toBe('{{1}}乙{{2}}');
    expect(out.blanks).toEqual(['甲', '丙']);
  });
});

describe('addSpan：拖选加空 / 选中已有空位＝还原', () => {
  const plain = '复习不是把原文再读一遍，而是在快要忘记的时候把它重新想起来。';

  it('普通拖选：加一个空位', () => {
    const res = addSpan(plain, [], 2, 6);
    expect(res.action).toBe('added');
    expect(res.spans).toEqual([{ start: 2, end: 6 }]);
  });

  it('首尾空白自动裁掉', () => {
    const res = addSpan('  甲乙丙丁戊己庚辛', [], 0, 7);
    expect(res.action).toBe('added');
    expect(res.spans).toEqual([{ start: 2, end: 7 }]);
  });

  it('全是空白 → 拒绝', () => {
    const res = addSpan('甲  乙', [], 1, 3);
    expect(res.action).toBe('rejected');
    expect(res.reason).toBe('empty');
  });

  it('选区整段落在已有空位里 → 按还原处理', () => {
    const first = addSpan(plain, [], 4, 8);
    const second = addSpan(plain, first.spans, 4, 8);
    expect(second.action).toBe('removed');
    expect(second.count).toBe(1);
    expect(second.spans).toEqual([]);
  });

  it('混合选区 → 保留已有空位，只补没挖过的文字', () => {
    /* 2026-12-04 体检 C2：旧断言是 [{4,10}]——把原空位（4-8）和新补的 8-10 合并，
       原答案被拼成长串，复习时这个空不可能答对。修复后两个空各留各的。 */
    const first = addSpan(plain, [], 4, 8);
    const second = addSpan(plain, first.spans, 6, 10);
    expect(second.action).toBe('added');
    expect(second.spans).toEqual([
      { start: 4, end: 8 },
      { start: 8, end: 10 },
    ]);
  });

  it('跨段拖选 → 按段切成多个空位', () => {
    const res = addSpan('第一行文字\n第二行文字', [], 0, 8);
    expect(res.action).toBe('added');
    expect(res.spans).toEqual([
      { start: 0, end: 5 },
      { start: 6, end: 8 },
    ]);
  });

  it('单个空位太长 → 拒绝', () => {
    const long = '啊'.repeat(MAX_SPAN + 1);
    const res = addSpan(long, [], 0, long.length);
    expect(res.action).toBe('rejected');
    expect(res.reason).toBe('tooLong');
  });

  it('设置「不限制挖空长度」传 Infinity → 长选区正常加入', () => {
    /* 2026-12-04 真机：Number.isFinite(Infinity) 为 false，旧实现把「不限制」
       当成缺省回退成 MAX_SPAN，导致开关打开后仍然报「一次挖太长了」。 */
    const visible = '前面留足够多的可见文字用于通过可见字数检查';
    const long = '啊'.repeat(MAX_SPAN * 2);
    const text = visible + long;
    const res = addSpan(text, [], visible.length, text.length, { maxSpan: Number.POSITIVE_INFINITY });
    expect(res.action).toBe('added');
    expect(res.spans).toEqual([{ start: visible.length, end: text.length }]);
  });

  it('挖完剩下的可见文字太少 → 拒绝', () => {
    const text = '甲乙丙丁';
    const res = addSpan(text, [], 0, text.length - (MIN_VISIBLE - 1));
    expect(res.action).toBe('rejected');
    expect(res.reason).toBe('visible');
  });
});

describe('点词挖空：相邻词并成一个空位', () => {
  const plain = '方鸿渐的每一段关系都在印证它';

  it('连点两个相邻词 → 合并成一个空，而不是两个各答一半', () => {
    const one = addSpan(plain, [], 0, 3);
    const two = addSpan(plain, one.spans, 3, 4);
    expect(two.action).toBe('added');
    expect(two.spans).toEqual([{ start: 0, end: 4 }]);
  });

  it('中间隔着标点/空格就不合并', () => {
    const text = '甲、乙、丙、丁、戊';
    const one = addSpan(text, [], 0, 1);
    const two = addSpan(text, one.spans, 2, 3);
    expect(two.spans).toEqual([{ start: 0, end: 1 }, { start: 2, end: 3 }]);
    expect(visibleLength(text, two.spans)).toBe(7);
  });
});

describe('触屏点词取消：只去掉点的那个词', () => {
  it('合并过的空位被点中间一段时，切成左右两段保留', () => {
    const spans = [{ start: 0, end: 9 }];
    expect(removeRangeFromSpans(spans, 3, 6)).toEqual([
      { start: 0, end: 3 },
      { start: 6, end: 9 },
    ]);
  });

  it('点整段就整段还原', () => {
    expect(removeRangeFromSpans([{ start: 2, end: 5 }], 2, 5)).toEqual([]);
  });

  it('没点到就不动', () => {
    const spans = [{ start: 0, end: 3 }];
    expect(removeRangeFromSpans(spans, 5, 7)).toEqual(spans);
  });
});

describe('remapClozeToText：改正文后把旧空位挪过去', () => {
  it('正文没变：空位一个不少', () => {
    const r = remapClozeToText('婚姻像一座城。「围城」', '婚姻像{{1}}。「围城」', ['一座城']);
    expect(r.text).toBe('婚姻像{{1}}。「围城」');
    expect(r.blanks).toEqual(['一座城']);
    expect(r.lost).toBe(0);
  });

  it('前面插了字：按原词重新定位', () => {
    const r = remapClozeToText('钱钟书说：婚姻像一座城。', '婚姻像{{1}}。', ['一座城']);
    expect(r.text).toBe('钱钟书说：婚姻像{{1}}。');
    expect(r.blanks).toEqual(['一座城']);
    expect(r.lost).toBe(0);
  });

  it('两个空位按顺序各自找回', () => {
    const r = remapClozeToText('甲乙丙丁戊', '{{1}}乙{{2}}丁戊', ['甲', '丙']);
    expect(r.blanks).toEqual(['甲', '丙']);
    expect(r.lost).toBe(0);
  });

  it('原词被删：丢掉这个空并计数，不种到别的字上', () => {
    const r = remapClozeToText('婚姻像围城。', '婚姻像{{1}}，围城。', ['一座城']);
    expect(r.blanks).toEqual([]);
    expect(r.lost).toBe(1);
    expect(r.text).toBe('婚姻像围城。');
  });

  it('旧数据本来就坏：全部当没找到，留给用户重挖', () => {
    const r = remapClozeToText('甲乙丙', '甲乙丙', ['']);
    expect(r.blanks).toEqual([]);
    expect(r.lost).toBe(0);
  });
});

describe('removeSpan / visibleLength', () => {
  it('点中空位就还原', () => {
    const spans = [{ start: 0, end: 2 }];
    expect(removeSpan(spans, 0, 2)).toEqual([]);
  });

  it('没点中什么都不动', () => {
    const spans = [{ start: 0, end: 2 }];
    expect(removeSpan(spans, 3, 5)).toEqual(spans);
  });

  it('可见字数 = 总字数 - 所有空位字数', () => {
    expect(visibleLength('甲乙丙丁', [{ start: 0, end: 2 }])).toBe(2);
  });
});
