/**
 * 换方式时复用卡上旧题面（2026-12-01）
 *
 * 用户口径：一张抽认卡改成做题卡，抽认卡那对问答要留着；再改回来时直接用它，
 * 不用再调一次 AI，「秒切换」。
 *
 * 这里只钉住「卡上到底有没有可复用的内容」这一条纯判断；真正的生成 / 写盘
 * 在 index.ts，由真机走一遍。判断错了会怎样：本该秒切的地方又去打模型，
 * 或者把半截内容当成完整题面摆出来。
 */
import { describe, expect, it } from 'vitest';
import { applyCardContent, reusableContentOf, type CardPrepareContext } from '../src/review/card-ai';
import type { ReviewCard } from '../src/review/data';
import type { QuizQuestion } from '../src/review/quiz-core/manager';

function card(over: Partial<ReviewCard> = {}): ReviewCard {
  return { key: 'sel:a.md:1', bookTitle: 'A', text: '一段原文', ...over };
}

function ctx(quiz: QuizQuestion[] | null = null): CardPrepareContext {
  return {
    mode: 'flashcard',
    loadCard: async () => null,
    updateCard: async () => true,
    loadQuiz: async () => quiz,
    saveQuiz: async () => undefined,
    makeAI: () => null,
  };
}

const question: QuizQuestion = {
  question: '这句话的主语是谁？',
  options: ['甲', '乙', '丙', '丁'],
  correctIndices: [1],
};

describe('换方式时取出卡上已有的题面', () => {
  it('抽认卡：卡上有问答就用它，原样返回', async () => {
    const qa = { q: '这句在说什么？', a: '一段原文', at: 1700000000000 };
    const got = await reusableContentOf(card({ mode: 'flashcard', qa }), ctx(), 'flashcard');
    expect(got).toEqual({ mode: 'flashcard', qa });
  });

  it('抽认卡：只有原文、没有问答 → 没有可复用的（照常去生成）', async () => {
    expect(await reusableContentOf(card({ mode: 'flashcard' }), ctx(), 'flashcard')).toBeNull();
  });

  it('抽认卡：问答被清成空白也算没有', async () => {
    expect(
      await reusableContentOf(card({ mode: 'flashcard', qa: { q: '  ', a: 'x', at: 1 } }), ctx(), 'flashcard'),
    ).toBeNull();
  });

  it('挖空卡：卡上挖空句完整就直接复用', async () => {
    const cloze = { text: '机翼是让空气{{1}}的机器', blanks: ['转向'], at: 1700000000000 };
    const got = await reusableContentOf(card({ mode: 'cloze', cloze }), ctx(), 'cloze');
    expect(got).toEqual({ mode: 'cloze', cloze });
  });

  it('挖空卡：挖空句里没有占位符 → 不可用（不能摆半截残句）', async () => {
    const cloze = { text: '机翼是让空气的机器', blanks: [], at: 1 };
    expect(await reusableContentOf(card({ mode: 'cloze', cloze }), ctx(), 'cloze')).toBeNull();
  });

  it('做题卡：题库里有题就复用', async () => {
    const got = await reusableContentOf(card({ mode: 'quiz' }), ctx([question]), 'quiz');
    expect(got).toEqual({ mode: 'quiz', questions: [question] });
  });

  it('做题卡：题库是空的 / 读不到 → 没有可复用的', async () => {
    expect(await reusableContentOf(card({ mode: 'quiz' }), ctx([]), 'quiz')).toBeNull();
    expect(await reusableContentOf(card({ mode: 'quiz' }), ctx(null), 'quiz')).toBeNull();
  });

  it('展开全文不需要内容：不在这里返回（由调用方直接切）', async () => {
    expect(await reusableContentOf(card({ mode: 'plain' }), ctx(), 'plain')).toBeNull();
  });
});

describe('换方式写盘时不碰别的方式的内容', () => {
  it('抽认卡 → 做题卡：只写题库与列表标题，卡上的问答原样保留', async () => {
    const patches: Partial<ReviewCard>[] = [];
    const base = card({ mode: 'flashcard', qa: { q: '问', a: '答', at: 1 } });
    const recorder: CardPrepareContext = {
      ...ctx([question]),
      updateCard: async (_key, patch) => {
        patches.push(patch);
        return true;
      },
    };
    const ok = await applyCardContent(base, recorder, { mode: 'quiz', questions: [question] });
    expect(ok).toBe(true);
    expect(patches.some((p) => 'qa' in p)).toBe(false);
    expect(base.qa).toEqual({ q: '问', a: '答', at: 1 });
  });

  it('做题卡 → 抽认卡：只写问答，题库文件不动', async () => {
    const patches: Partial<ReviewCard>[] = [];
    const base = card({ mode: 'quiz' });
    const recorder: CardPrepareContext = {
      ...ctx(),
      updateCard: async (_key, patch) => {
        patches.push(patch);
        return true;
      },
    };
    await applyCardContent(base, recorder, { mode: 'flashcard', qa: { q: '问2', a: '原文', at: 2 } });
    expect(patches).toEqual([{ qa: { q: '问2', a: '原文', at: 2 } }]);
  });
});
