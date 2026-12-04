/* ============================================================
 * bz · 反向卡的 AI 改写（review/reverse-ai.ts）
 *
 * 机械反向卡是「问题与答案直接对调」：正面只剩原卡答案那几个字，孤立、
 * 读不懂；背面却是原卡整句问题。预览里一眼就能看出别扭。
 *
 * 这里让模型按**卡片标题 + 内容**重写一张：正面用一条线索把原卡答案
 * 引出来（能独立读懂），背面凝练原卡问题问到的那个事实。
 *
 * 三条硬约束：
 *   1. 只能用原卡已有的信息，不许编造原文没有的人名、情节；
 *   2. 两面都必须是能独立复习的句子，不能是光秃秃的名词；
 *   3. 拿不到合格结果就返回 null，由调用方退回机械对调——宁可普通，
 *      也不要一张读不通的卡。
 * ============================================================ */
import type { AIService } from '../core/ai';
import type { ReviewCard } from './data';
import { aiTextOf } from './card-text';
import { parseLooseJson } from './loose-json';
import { locale } from '../i18n/strings';
import { cardTitleOf } from './card-title';

/** 正面最长这么长：再长就变阅读理解，预览里也放不下 */
const MAX_Q = 120;
/** 背面要短：提示词与校验共用这一个数，免得两套真相源 */
const MAX_A = 60;

export interface ReverseDraft {
  q: string;
  a: string;
}

/**
 * 拼提示词。
 *
 * 强调「正面不能只是孤零零的名词」不是客套：模型默认会把原卡答案原样
 * 抄到正面，那和机械对调没有区别。
 */
export function buildReversePrompt(card: ReviewCard): string {
  const q = String(card.qa?.q ?? '').trim();
  const a = String(card.qa?.a ?? '').trim();
  const title = cardTitleOf(card);
  const where = [String(card.bookTitle ?? '').trim(), String(card.chapterTitle ?? '').trim()]
    .filter(Boolean).join(' · ');
  const source = aiTextOf(card).trim();

  if (locale() !== 'zh') {
    return [
      'You are a memory-card designer. Below is a flashcard (front = question, back = answer).',
      'Turn it into a "reverse card": the front asks about the answer, and the back recalls what the original question was getting at.',
      '',
      'Original card:',
      `Title: ${title}`,
      ...(where ? [`Source: ${where}`] : []),
      `Question: ${q}`,
      `Answer: ${a}`,
      '',
      'Requirements:',
      '1. The front (q) puts the answer first and asks what role it plays, in a self-contained sentence — never a bare noun;',
      '2. The back (a) must be short and state the role itself (e.g. "his fiancée"), not repeat the answer;',
      '3. Do not mechanically copy the original question and answer;',
      '4. Use only information present on the original card. Invent nothing;',
      '5. Output only one JSON object, no explanation, no code block:',
      '{"q": "front", "a": "back"}',
      '',
      'Example:',
      'Original: question "Who is Fang Hongjian\'s fiancee in Fortress Besieged?" answer "Zhou Shu-ying"',
      'Reverse: {"q": "Who is Zhou Shu-ying to Fang Hongjian in Fortress Besieged?", "a": "His fiancee"}',
      ...(source ? ['', `Highlight: ${source}`] : []),
    ].join('\n');
  }

  return [
    '你是记忆卡片设计助手。下面是一张抽认卡（正面是问题，背面是答案）。',
    '请把它做成一张「反向卡」：正面给出原卡的答案作为线索，背面回答它对应的是什么。',
    '',
    '原卡：',
    `标题：${title}`,
    ...(where ? [`出处：${where}`] : []),
    `问题：${q}`,
    `答案：${a}`,
    '',
    '反向卡要求：',
    '1. 正面（q）把原卡答案放在主语位置，问它在这里是什么身份 / 起什么作用，要能独立读懂，不能只是孤零零的名词；',
    '2. 背面（a）要简短，回答的是那个身份 / 作用（例如「未婚妻」），不是把答案再抄一遍；',
    '3. 不要机械照搬原卡的问题和答案；',
    '4. 只能用原卡已有的信息，不许编造原文没有的人名、情节；',
    '5. 只输出一个 JSON 对象，不要解释、不要代码块：',
    '{"q": "正面", "a": "背面"}',
    '',
    '示例：',
    '原卡：问题「《围城》里方鸿渐的未婚妻叫什么名字？」答案「周淑英」',
    '反向卡：{"q": "周淑英是《围城》里方鸿渐的什么人？", "a": "未婚妻"}',
    ...(source ? ['', `划线原文：${source}`] : []),
  ].join('\n');
}

/** 模型回复的 JSON 形状：字段先当 unknown，取值时再逐个收窄 */
interface ReverseReply {
  q?: unknown;
  question?: unknown;
  a?: unknown;
  answer?: unknown;
}

function fieldText(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

/** 从模型回复里取正反面；解析不出来、字段缺失、过长、两面相同或正面照搬原问题都返回 null */
export function parseReverseDraft(reply: string, card?: ReviewCard): ReverseDraft | null {
  const text = String(reply ?? '');
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first < 0 || last <= first) return null;
  const parsed: unknown = parseLooseJson(text.slice(first, last + 1));
  if (!parsed || typeof parsed !== 'object') return null;
  const o = parsed as Record<string, unknown>;
  const r: ReverseReply = { q: o.q, question: o.question, a: o.a, answer: o.answer };
  const q = (fieldText(r.q) || fieldText(r.question)).replace(/\s+/g, ' ').trim();
  const a = (fieldText(r.a) || fieldText(r.answer)).replace(/\s+/g, ' ').trim();
  if (!q || !a || q === a) return null;
  if (Array.from(q).length > MAX_Q || Array.from(a).length > MAX_A) return null;
  /* 正面照搬原卡问题 = 没做成反向卡，等于复制一张，退回机械对调 */
  const origQ = String(card?.qa?.q ?? '').trim();
  if (origQ && q === origQ) return null;
  return { q, a };
}

/**
 * 让模型改写一张反向卡。
 *
 * 任何失败都返回 null（没配 AI、网络断了、回复不合规），调用方据此退回
 * 机械对调。这一层不打日志、不弹窗。
 */
export async function generateReverseDraft(
  card: ReviewCard,
  makeAI: () => AIService | null,
): Promise<ReverseDraft | null> {
  let ai: AIService | null = null;
  try {
    ai = makeAI();
  } catch {
    return null;
  }
  if (!ai) return null;
  try {
    const reply = await ai.json(buildReversePrompt(card));
    return parseReverseDraft(String(reply ?? ''), card);
  } catch {
    return null;
  }
}
