/**
 * 反向卡的 AI 改写（review/reverse-ai.ts）
 *
 * 机械对调的问题：正面只剩原卡答案那几个字，孤零零读不懂。这里钉住三件事：
 *   1. 提示词把原卡的标题、问题、答案都带进去（模型要据此改写）；
 *   2. 解析要宽容（模型爱包 ```json、爱留尾逗号），但不合格一律返回 null；
 *   3. 任何失败都返回 null，由调用方退回机械对调。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildReversePrompt, generateReverseDraft, parseReverseDraft } from '../src/review/reverse-ai';
import type { ReviewCard } from '../src/review/data';
import type { AIService } from '../src/core/ai';
import { setLocale } from '../src/i18n/strings';

const card: ReviewCard = {
  key: 'reader:b1:h1',
  bookTitle: '围城',
  chapterTitle: '第一章',
  text: '白拉日隆子爵号',
  qa: { q: '方鸿渐回国时乘坐的船叫什么名字', a: '白拉日隆子爵号', at: 0 },
};

const makeAI = (reply: string) => (): AIService => ({ json: async () => reply } as unknown as AIService);

afterEach(() => setLocale('zh'));

describe('提示词', () => {
  it('中文提示词带上标题、问题、答案与 JSON 输出要求', () => {
    const p = buildReversePrompt(card);
    expect(p).toContain('反向卡');
    expect(p).toContain('方鸿渐回国时乘坐的船叫什么名字');
    expect(p).toContain('白拉日隆子爵号');
    expect(p).toContain('{"q"');
  });

  it('英文界面走英文提示词', () => {
    setLocale('en');
    const p = buildReversePrompt(card);
    expect(p).toContain('reverse card');
    expect(p).toContain('{"q"');
    expect(p).not.toContain('反向卡');
  });

  it('没配章节时不渲染空的出处行', () => {
    const p = buildReversePrompt({ key: 'k', bookTitle: '围城', text: 'x', qa: { q: 'q', a: 'a', at: 0 } });
    expect(p).toContain('围城');
    expect(p).not.toContain('·');
  });
});

describe('解析', () => {
  it('正常 JSON 取正反面', () => {
    expect(parseReverseDraft('{"q":"《围城》里方鸿渐坐的那条法国邮船叫什么？","a":"白拉日隆子爵号"}'))
      .toEqual({ q: '《围城》里方鸿渐坐的那条法国邮船叫什么？', a: '白拉日隆子爵号' });
  });

  it('宽容解析：```json 包裹与尾逗号都能过', () => {
    const reply = '```json\n{"q":"这条船在书里是谁回国时坐的？","a":"方鸿渐",}\n```';
    expect(parseReverseDraft(reply)).toEqual({ q: '这条船在书里是谁回国时坐的？', a: '方鸿渐' });
  });

  it('两面相同视为失败（等于没改写）', () => {
    expect(parseReverseDraft('{"q":"同一句","a":"同一句"}')).toBeNull();
  });

  it('缺字段、空串、超长都返回 null', () => {
    expect(parseReverseDraft('{"q":"只有问题"}')).toBeNull();
    expect(parseReverseDraft('{"q":"  ","a":"答案"}')).toBeNull();
    expect(parseReverseDraft(JSON.stringify({ q: '题'.repeat(121), a: '答案' }))).toBeNull();
  });

  it('不是 JSON 就返回 null', () => {
    expect(parseReverseDraft('好的，我改好了')).toBeNull();
  });
});

describe('生成', () => {
  it('模型可用时返回改写结果', async () => {
    const draft = await generateReverseDraft(card, makeAI('{"q":"《围城》里方鸿渐坐的船叫什么？","a":"白拉日隆子爵号"}'));
    expect(draft).toEqual({ q: '《围城》里方鸿渐坐的船叫什么？', a: '白拉日隆子爵号' });
  });

  it('没配 AI 返回 null（调用方退回机械对调）', async () => {
    expect(await generateReverseDraft(card, () => null)).toBeNull();
  });

  it('模型报错也返回 null，不往外抛', async () => {
    const boom = (): AIService => ({ json: async () => { throw new Error('502'); } } as unknown as AIService);
    expect(await generateReverseDraft(card, boom)).toBeNull();
  });
});
