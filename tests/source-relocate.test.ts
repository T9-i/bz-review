import { describe, expect, it } from 'vitest';
import { bigramScore, relocateSourceText } from '../src/review/source-relocate';

describe('relocateSourceText', () => {
  it('原文还在：精确命中，返回原区间', () => {
    const note = '# 记忆\n\n短时记忆的容量约为七个组块。\n\n长时记忆几乎无限。';
    const old = '短时记忆的容量约为七个组块。';
    const res = relocateSourceText(note, old, 0);
    expect(res?.exact).toBe(true);
    expect(res?.text).toBe(old);
    expect(note.slice(res!.from, res!.to)).toBe(old);
  });

  it('同一段出现两次：取离原偏移近的那处', () => {
    const note = '开头。\n\n重复的一段话。\n\n中间。\n\n重复的一段话。\n\n结尾。';
    const first = note.indexOf('重复的一段话');
    const second = note.indexOf('重复的一段话', first + 1);
    expect(relocateSourceText(note, '重复的一段话', second)?.from).toBe(second);
    expect(relocateSourceText(note, '重复的一段话', first)?.from).toBe(first);
  });

  it('原文被改过：模糊找回同一段，而不是切到别处', () => {
    const note = [
      '# 笔记',
      '',
      '今天读了《认知心理学》第三章，里面讲到工作记忆的容量非常有限，需要靠组块来突破。',
      '',
      '另一段无关的话。',
    ].join('\n');
    const old = '今天读了《认知心理学》，里面讲到工作记忆的容量有限。';
    const res = relocateSourceText(note, old, 0);
    expect(res).not.toBeNull();
    expect(res!.exact).toBe(false);
    expect(res!.score).toBeGreaterThanOrEqual(0.5);
    expect(res!.text).toContain('工作记忆');
  });

  it('段落被大改：只取回段落，不把 Markdown 标题带进来', () => {
    const note = '# 改动测试\n\n短时记忆很有限，需要借助组块来突破；长时记忆的容量几乎无限，但提取需要线索。\n';
    const old = '短时记忆的容量约为七个组块，超过就需要借助组块来突破；长时记忆的容量几乎无限，但提取需要线索。';
    const res = relocateSourceText(note, old, 8);
    expect(res).not.toBeNull();
    expect(res!.text.startsWith('#')).toBe(false);
    expect(res!.text.startsWith('短时记忆很有限')).toBe(true);
    expect(note.slice(res!.from, res!.to)).toBe(res!.text);
  });

  it('笔记里根本没有这段：返回 null', () => {
    const note = '# 笔记\n\n只有一句完全无关的话。';
    expect(relocateSourceText(note, '短时记忆的容量约为七个组块。', 0)).toBeNull();
  });

  it('整篇笔记卡：笔记改了几处，仍按整篇重新取', () => {
    const old = `# 标题\n\n${'这是一段很长的笔记内容，用来模拟整篇笔记加入复习。'.repeat(20)}`;
    const note = `${old}\n\n后来又补了一句。`;
    const res = relocateSourceText(note, old, 0);
    expect(res).not.toBeNull();
    expect(res!.text).toContain('后来又补了一句');
    expect(res!.text.startsWith('# 标题')).toBe(true);
  });

  it('空输入：不抛错', () => {
    expect(relocateSourceText('', 'abc')).toBeNull();
    expect(relocateSourceText('abc', '')).toBeNull();
  });
});

describe('bigramScore', () => {
  it('完全相同为 1，毫不相干接近 0', () => {
    expect(bigramScore('工作记忆容量有限', '工作记忆容量有限')).toBe(1);
    expect(bigramScore('工作记忆容量有限', '今天天气很好')).toBeLessThan(0.2);
  });

  it('忽略空白差异', () => {
    expect(bigramScore('工作 记忆\n容量', '工作记忆容量')).toBe(1);
  });
});
