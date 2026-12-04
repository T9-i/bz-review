/* ============================================================
 * bz · 划线卡的题库（review/card-quiz.ts）
 *
 * 一条划线也能出选择题，但它跟「一篇笔记出题」不是一回事：
 *
 *   · **题量跟着长短走**。一整段话能问出十来个角度，一句话只够问三道。
 *     所以按字数折算，最少 3 道、最多 15 道。
 *   · **一次生成、之后固定**。题库进了卡就存下来，每轮复习只从里面抽
 *     三分之一——每次都重新出题，等于每次都在做新卷子，复习就没有「温故」
 *     可言了。
 *   · **脏题不进会话**。四个选项、正确项索引 0~3，缺一条就丢；宁可少一道，
 *     也不能让用户点了个「没有正确答案」的选项。
 * ============================================================ */
import type { AIService } from '../core/ai';
import type { ReviewCard } from './data';
import type { QuizQuestion } from './quiz-core/manager';
import { aiTextOf } from './card-text';
import { parseLooseJson } from './loose-json';
import { locale } from '../i18n/strings';
import { tryGetSettings } from '../core/settings-provider';

/** 设置里的出题难度提示（与「做题家」出题同一套语义；random/空 = 不写） */
function difficultyHint(zh: boolean): string {
  let d = '';
  try {
    d = String(tryGetSettings().difficulty ?? '');
  } catch {
    d = '';
  }
  if (d === 'easy') return zh ? '难度：基础概念题，选项区分明显，不要设陷阱。' : 'Difficulty: basic concept questions with clearly distinct options, no traps.';
  if (d === 'medium') return zh ? '难度：中等，可考细节辨析，选项要有一定迷惑性。' : 'Difficulty: medium; test fine distinctions and make options somewhat tempting.';
  if (d === 'hard') return zh ? '难度：偏难，可涉及推理与多知识点交叉，选项要有较强迷惑性。' : 'Difficulty: hard; require reasoning and cross-topic connections with strongly tempting options.';
  return '';
}

/** 设置里「允许多选题」是否打开（默认开；单测等没注入设置环境时按默认处理） */
function multiChoiceOn(): boolean {
  try {
    return tryGetSettings().enableMultipleChoice !== false;
  } catch {
    return true;
  }
}

/** 一道题最少要多少字才够问出东西 */
const CHARS_PER_QUESTION = 40;
export const QUIZ_MIN = 3;
export const QUIZ_MAX = 15;
/** 每轮抽多少：分母。3 = 抽三分之一 */
export const QUIZ_RATIO = 3;

/** 把 unknown 收窄成数组（避免 Array.isArray 直接把 unknown 收成 any[]） */
function isUnknownArray(v: unknown): v is unknown[] {
  return Array.isArray(v);
}

/** unknown → 文本：string/number/boolean 走 String，nullish 与对象当空串（题目文本不接受对象） */
function asText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  return '';
}

/**
 * 这条划线出几道题。
 *
 * 短划线（几十字）保底 3 道，长段落按每 40 字一道往上加，15 道封顶——
 * 再多就不是考回忆，是考耐心。
 */
export function quizCountFor(text: string): number {
  const len = Array.from(String(text ?? '').trim()).length;
  if (!len) return QUIZ_MIN;
  const byLength = Math.round(len / CHARS_PER_QUESTION);
  return Math.min(QUIZ_MAX, Math.max(QUIZ_MIN, byLength));
}

/** 拼出题提示词：四选一、带一句解析、只输出 JSON */
export function buildCardQuizPrompt(card: ReviewCard, count: number, extra?: string): string {
  const book = String(card.bookTitle ?? '').trim();
  const chapter = String(card.chapterTitle ?? '').trim();
  const idea = String(card.comment ?? '').trim();
  const ask = String(extra ?? '').trim();
  const n = Math.min(QUIZ_MAX, Math.max(QUIZ_MIN, Math.round(Number(count) || QUIZ_MIN)));
  /* 2026-12-04：做题卡之前写死单选，设置里的「允许多选题」对这条件根本不生效。
     现在按设置放开：打开时允许 2~3 个正确项，并明确要求优先出多选题。 */
  const multi = multiChoiceOn();
  if (locale() !== 'zh') {
    const enWhere = chapter ? `"${book}" ${chapter}` : `"${book}"`;
    const answerRule = multi
      ? 'one or more correct answers (try to include multiple-choice questions with 2-3 correct options when the content allows)'
      : 'exactly one correct answer';
    return [
      `Below is a reading highlight from ${enWhere}. Create ${n} multiple-choice questions (four options each).`,
      '',
      'Requirements:',
      `1. Exactly ${n} questions; each has four options and ${answerRule}.`,
      '2. Ask what the highlight says and why, not things like "which book is this from" that the title gives away.',
      '3. Distractors should look real but must be decidable from the highlight itself.',
      '4. Each question has an explain: one sentence resolving the answer and pointing to the source evidence.',
      '5. Output JSON only, no explanation, no code block.',
      ask ? `6. Extra requirement from the user: ${ask}` : '',
      difficultyHint(false),
      '',
      'Structure:',
      '{"questions":[{"question":"question","options":["A","B","C","D"],"correctIndices":[0],"explain":"explanation"}]}',
      '',
      idea ? `My note at the time: ${idea}` : '',
      `Highlight: ${aiTextOf(card)}`,
    ]
      .filter((line) => line !== '')
      .join('\n');
  }
  const where = chapter ? `《${book}》${chapter}` : `《${book}》`;
  const answerRule = multi
    ? '正确答案可以是一个或多个；内容适合时优先出多选题（正确选项 2~3 个）'
    : '有且只有一个正确答案';
  return [
    `下面是一条读书划线（${where}），请据此出 ${n} 道四选一的选择题。`,
    '',
    '要求：',
    `1. 一共 ${n} 道，每题四个选项、${answerRule}；`,
    '2. 题目问的是划线里说了什么、为什么这么说，不要问「这段话出自哪本书」这种靠书名就能猜的；',
    '3. 干扰项要像真的，但必须能从划线内容判出真假；',
    '4. 每题带一句 explain：一句话解析正确答案，并点出原文依据；',
    '5. 只输出 JSON，不要解释、不要代码块。',
    ask ? `6. 用户补充要求（必须遵守）：${ask}` : '',
    difficultyHint(true),
    '',
    '结构：',
    '{"questions":[{"question":"题目","options":["A","B","C","D"],"correctIndices":[0],"explain":"解析"}]}',
    '',
    idea ? `我当时的想法：${idea}` : '',
    `划线原文：${aiTextOf(card)}`,
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/** 一道题合不合格：题干非空、四个选项都非空、正确项索引都在 0~3 */
function validQuestion(raw: unknown): QuizQuestion | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const question = asText(r.question).trim();
  if (!question) return null;
  const options = isUnknownArray(r.options) ? r.options.map((o: unknown) => asText(o).trim()) : [];
  if (options.length !== 4 || options.some((o: string) => !o)) return null;
  const indices = isUnknownArray(r.correctIndices)
    ? r.correctIndices.filter((i: unknown): i is number => typeof i === 'number' && Number.isInteger(i) && i >= 0 && i <= 3)
    : [];
  const uniq = Array.from(new Set(indices));
  if (!uniq.length) return null;
  const explain = asText(r.explain).trim();
  return explain ? { question, options, correctIndices: uniq, explain } : { question, options, correctIndices: uniq };
}

/**
 * 从模型回复里取题目。
 *
 * 宽容解析（模型爱包一层代码块或前言），但校验不宽容：坏题整道丢掉。
 * 一道都不剩就返回 null——调用方据此说「这次没生成出来」，而不是拿空数组
 * 当成「题库是空的」。
 */
export function parseCardQuiz(reply: string, limit = QUIZ_MAX): QuizQuestion[] | null {
  const text = String(reply ?? '');
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first < 0 || last <= first) return null;

  const parsed: unknown = parseLooseJson(text.slice(first, last + 1));
  if (!parsed || typeof parsed !== 'object') return null;
  const raw = (parsed as Record<string, unknown>).questions;
  if (!isUnknownArray(raw) || !raw.length) return null;

  const cap = Math.max(1, Math.min(QUIZ_MAX, Math.round(Number(limit) || QUIZ_MAX)));
  const out: QuizQuestion[] = [];
  for (const item of raw) {
    if (out.length >= cap) break;
    const q = validQuestion(item);
    if (q) out.push(q);
  }
  return out.length ? out : null;
}

/**
 * 让模型出一次题。
 *
 * 任何失败都返回 null（没配 AI、网络断了、回复不合规）——调用方把这张卡
 * 降级成「展开全文」，不能因为题库没生成出来就复习不了。
 */
export async function generateCardQuiz(
  card: ReviewCard,
  makeAI: () => AIService | null,
  count?: number,
  extra?: string,
): Promise<QuizQuestion[] | null> {
  let ai: AIService | null = null;
  try {
    ai = makeAI();
  } catch {
    return null;
  }
  if (!ai) return null;
  const n = Math.min(QUIZ_MAX, Math.max(QUIZ_MIN, Math.round(Number(count) || quizCountFor(aiTextOf(card)))));
  try {
    const reply = await ai.json(buildCardQuizPrompt(card, n, extra));
    return parseCardQuiz(String(reply ?? ''), n);
  } catch {
    return null;
  }
}

/**
 * 只出一道（确认题面那屏的「补一道题」）。
 *
 * 与整份题库分开：整份按篇幅算 3~15 道，补题只要一道；共用生成器会被
 * QUIZ_MIN 卡住，一次补三道，用户以为按钮坏了。提示词也只要求一道。
 */
export function buildSingleQuizPrompt(card: ReviewCard): string {
  const book = String(card.bookTitle ?? '').trim();
  const chapter = String(card.chapterTitle ?? '').trim();
  const multi = multiChoiceOn();
  if (locale() !== 'zh') {
    const enWhere = chapter ? `"${book}" ${chapter}` : `"${book}"`;
    const answerRule = multi
      ? 'one or more correct answers (2-3 when the content allows)'
      : 'exactly one correct answer';
    return [
      `Below is a reading highlight from ${enWhere}. Create one more multiple-choice question (four options).`,
      '',
      'Requirements:',
      `1. Exactly one question, four options and ${answerRule}.`,
      '2. Ask what the highlight says and why, not things like "which book is this from" that the title gives away.',
      '3. Distractors should look real but must be decidable from the highlight itself.',
      '4. Include an explain: one sentence resolving the answer and pointing to the source evidence.',
      '5. Output JSON only, no explanation, no code block.',
      '',
      'Structure:',
      '{"questions":[{"question":"question","options":["A","B","C","D"],"correctIndices":[0],"explain":"explanation"}]}',
      '',
      `Highlight: ${aiTextOf(card)}`,
    ].join('\n');
  }
  const where = chapter ? `《${book}》${chapter}` : `《${book}》`;
  const answerRule = multi
    ? '正确答案可以是一个或多个（内容适合时给 2~3 个）'
    : '有且只有一个正确答案';
  return [
    `下面是一条读书划线（${where}），请再出一道四选一的选择题。`,
    '',
    '要求：',
    `1. 只出一道，四个选项、${answerRule}；`,
    '2. 问的是划线里说了什么、为什么这么说，不要问「出自哪本书」这种靠书名就能猜的；',
    '3. 干扰项要像真的，但必须能从划线内容判出真假；',
    '4. 带一句 explain：一句话解析正确答案，并点出原文依据；',
    '5. 只输出 JSON，不要解释、不要代码块。',
    '',
    '结构：',
    '{"questions":[{"question":"题目","options":["A","B","C","D"],"correctIndices":[0],"explain":"解析"}]}',
    '',
    `划线原文：${aiTextOf(card)}`,
  ].join('\n');
}

/** 补一道题：任何失败返回 null（调用方给一句「这次没补出来」） */
export async function generateOneQuizQuestion(
  card: ReviewCard,
  makeAI: () => AIService | null,
): Promise<QuizQuestion | null> {
  let ai: AIService | null = null;
  try {
    ai = makeAI();
  } catch {
    return null;
  }
  if (!ai) return null;
  try {
    const reply = await ai.json(buildSingleQuizPrompt(card));
    const list = parseCardQuiz(String(reply ?? ''), 1);
    return list?.[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * 这一轮抽哪几道。
 *
 * 固定抽三分之一（至少一道）：题库 15 道就抽 5 道，3 道就抽 1 道。洗牌用
 * 调用方给的随机源，测试里好钉住。
 */
export function pickCardQuestions(
  list: readonly QuizQuestion[],
  ratio: number = QUIZ_RATIO,
  rand: () => number = Math.random,
  shuffle = true,
): QuizQuestion[] {
  const all = Array.from(list ?? []);
  if (!all.length) return [];
  const r = Math.max(1, Math.round(Number(ratio) || QUIZ_RATIO));
  const k = Math.max(1, Math.ceil(all.length / r));
  if (!shuffle) return all.slice(0, k);
  for (let i = all.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, k);
}
