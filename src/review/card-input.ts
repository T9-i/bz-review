/**
 * 外部交来的卡片 → 排期表里的卡片（review/card-input.ts）
 *
 * 纯函数，不碰 obsidian、不碰 IO——只回答「这条输入能不能收、收进来长什么样」。
 * 抽出来是因为它有两个容易写错的口径，而且都只能靠断言钉住：
 *
 *   1. **qa 是「已经出好的题」**。阅读器把题出好了才交过来，这里必须原样存下，
 *      并补上生成时间；空问句当作没给（走原来的生成路径），空答案退回原文
 *      （不能让卡的背面空着）。
 *   2. **空钥匙 / 空原文一律不收**。没有这两样，卡片在复习时是一张白纸。
 */
import type { ReviewCard } from './data';
import type { ReviewCardInput } from './reader-api';
import type { QuizQuestion } from './quiz-core/manager';
import { noteSourceOf } from './note-source';
import { validateCloze } from './cloze';

const CARD_MODES: readonly string[] = ['flashcard', 'quiz', 'cloze', 'media', 'occlusion', 'context', 'plain'];

/**
 * 阅读器交来的题目 → Review 题库格式。
 * 只有题干和选项都齐的题才留；空题写进题库会让用户点开一张「没有题的做题卡」。
 */
export function normalizeQuestions(
  raw: ReviewCardInput['questions'],
): QuizQuestion[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((q) => q && String(q.q ?? '').trim() && Array.isArray(q.options) && q.options.length > 0)
    .map((q) => {
      const options = q.options.map((o) => String(o ?? ''));
      const correctIndices = Array.isArray(q.correct)
        ? q.correct.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < options.length)
        : [];
      const out: QuizQuestion = {
        question: String(q.q).trim(),
        options,
        correctIndices,
      };
      if (q.explain) out.explain = String(q.explain);
      return out;
    })
    /* 没有有效正确答案的题必须丢掉：correct 缺失或索引全越界时会得到空数组，
       这种题进题库后 session 判为多选、correct=[] → 用户怎么答都判错。
       card-quiz.ts / generator.ts 都有同样的非空校验，这里不能漏。 */
    .filter((q) => q.correctIndices.length > 0);
}

/**
 * 图片遮挡的脏值防线：图片路径必须非空，每块区域要有数字坐标和正宽高。
 * 坐标是百分比（0-100），越界的不收——复习时会盖到图外面去。
 */
/** 这条输入有没有「可用的遮挡内容」：有图 + 至少一块区域。落库层与归一层共用 */
export function hasOcclusionContent(raw: unknown): boolean {
  const o = raw as { image?: unknown; regions?: unknown } | null | undefined;
  return !!o
    && typeof o.image === 'string'
    && o.image.trim() !== ''
    && Array.isArray(o.regions)
    && o.regions.length > 0;
}

/** 纯图/音频卡：没有正文也应允许入库（2026-12-02，Anki 整包导入用） */
export function hasMediaContent(raw: unknown): boolean {
  const m = raw as { images?: unknown; audio?: unknown } | null | undefined;
  return !!m
    && ((Array.isArray(m.images) && m.images.some((p) => typeof p === 'string' && p.trim() !== ''))
      || (typeof m.audio === 'string' && m.audio.trim() !== ''));
}
function cleanOcclusion(
  raw: ReviewCardInput['occlusion'],
): ReviewCard['occlusion'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const image = String(raw.image ?? '').trim();
  if (!image) return null;
  const list: Array<{ x: number; y: number; w: number; h: number; label: string }> = [];
  for (const r of Array.isArray(raw.regions) ? raw.regions : []) {
    const x = Number(r?.x);
    const y = Number(r?.y);
    const w = Number(r?.w);
    const h = Number(r?.h);
    if (![x, y, w, h].every(Number.isFinite)) continue;
    if (w <= 0 || h <= 0) continue;
    if (x < 0 || y < 0 || x > 100 || y > 100) continue;
    /* 只查左上角不够：宽高把框顶出图片同样会盖到外面，留 0.01 容差吸收浮点 */
    if (x + w > 100.01 || y + h > 100.01) continue;
    list.push({ x, y, w, h, label: String(r?.label ?? '').trim() });
  }
  if (!list.length) return null;
  return { image, regions: list };
}

/**
 * 归一一条外部输入；收不了返回 null。
 *
 * `now` 可注入，测试里好钉住 `qa.at`。
 */
export function normalizeCardInput(input: ReviewCardInput, now: number = Date.now()): ReviewCard | null {
  const key = String(input?.key ?? '').trim();
  const text = String(input?.text ?? '').trim();
  const occlusion = cleanOcclusion(input?.occlusion);
  /* 2026-12-02：图片遮挡卡没有正文——卡片内容就是「图 + 几块区域」，正文是空的。
     其余卡（包括媒体卡）仍要求非空正文，白纸卡不收。 */
  if (!key || (!text && !occlusion)) return null;

  const card: ReviewCard = {
    key,
    bookTitle: String(input.bookTitle ?? ''),
    text: String(input.text ?? ''),
  };
  /* 只给模型看的节选：与全文相同就不存，免得同一段正文在盘上存两份 */
  const aiText = String(input.aiText ?? '').trim();
  if (aiText && aiText !== text) card.aiText = aiText;
  if (input.chapterTitle) card.chapterTitle = String(input.chapterTitle);
  if (input.comment) card.comment = String(input.comment);
  if (input.backlink) card.backlink = String(input.backlink);
  /* 笔记选段出处：只收合法范围，脏值丢掉，不留下半截出处 */
  const note = noteSourceOf(input.sourceNote);
  if (note) card.sourceNote = note;
  if (input.context) card.context = input.context;
  /* 方式由 Reader 在制卡那一刻定下；这里是唯一的落库入口，丢了就只能按全局
     默认方式重盖——用户选的填空会变成抽认卡，选的做题会退化成看原文。 */
  if (typeof input.mode === 'string' && CARD_MODES.includes(input.mode)) {
    card.mode = input.mode;
  }
  /* 媒体卡 / 图片遮挡的内容随输入一起交来，原样收下（路径由调用方保证在库内） */
  if (input.media) card.media = input.media;
  if (occlusion) card.occlusion = occlusion;
  /* 挖空卡（2026-11-21）：制卡流程里用户手工挖好的空位随卡交来，
     过了校验就原样存下；没过就不设，退回后台按方式生成，至少不会存一张坏卡。 */
  if (input.cloze) {
    const valid = validateCloze(input.cloze, text);
    /* 时间戳统一走调用方给的 now（与 qa 同口径，测试可注入） */
    if (valid) {
      /* 随卡交来的挖空一律视为用户内容：阅读器/制卡面板里确认过的题面，
         后台补内容不得覆盖（显式「重新生成」仍可换掉）。 */
      card.cloze = {
        text: valid.text,
        blanks: valid.blanks,
        at: now,
        manual: true,
      };
    }
  }

  const q = String(input?.qa?.q ?? '').trim();
  if (q) {
    const a = String(input?.qa?.a ?? '').trim() || text;
    card.qa = { q, a, at: now };
  }
  /* 阅读器交来已出好的做题卡：题目落进独立题库，卡上回填标题供复习列表显示。
     2026-11-20 起 Reader 会随卡交来自家 AI 生成、用户改过的标题，那个才是准的；
     老版本 Reader 没这个字段时才回退到第一题题干，避免把改过的标题冲掉。 */
  /* 媒体卡正面提示：纯展示字段，原样收下（没填就是空） */
  const frontHint = String(input.frontHint ?? '').trim();
  if (frontHint) card.frontHint = frontHint;
  const explicitTitle = String(input.displayTitle ?? '').trim();
  if (explicitTitle) {
    card.displayTitle = explicitTitle;
  } else {
    const questions = normalizeQuestions(input.questions);
    const firstQ = String(questions[0]?.question ?? '').trim();
    if (firstQ) card.displayTitle = firstQ;
  }
  return card;
}

/** 这批输入里哪些已经带了题面（不用再排队生成） */
export function keysWithQa(cards: readonly ReviewCard[]): Set<string> {
  const out = new Set<string>();
  for (const c of cards) if (c.qa) out.add(c.key);
  return out;
}
