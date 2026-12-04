import { describe, expect, it } from 'vitest';
import type { ReviewItem } from '../src/review/data';
import {
  buildDeckTagModel,
  deckNameTaken,
  deckTagDirty,
  normalizeDeckName,
  offerSourceDeck,
  otherCountOf,
  targetDeckOf,
} from '../src/review/deck-tag-model';

function base(over: Partial<ReviewItem>): ReviewItem {
  return {
    id: over.id ?? over.filePath ?? 'x',
    filePath: over.filePath ?? 'x.md',
    name: over.name ?? 'x',
    reviewStart: '2026-12-01T00:00:00.000Z',
    stage: 0,
    phase: 'ladder',
    stability: 1,
    difficulty: 1,
    reviewHistory: [],
    totalReviews: 0,
    averageConfidence: 0,
    nextReviewDate: null,
    lastReviewed: null,
    lastDifficulty: null,
    completed: false,
    ...over,
  };
}

function card(over: Partial<ReviewItem> = {}): ReviewItem {
  return base({
    kind: 'card',
    card: {
      key: 'reader:book:1',
      bookTitle: '围城',
      chapterTitle: '第三章',
      text: '天下只有两种人。',
      mode: 'flashcard',
      qa: { q: '方鸿渐用吃葡萄比喻哪两种人？', a: '两种人。', at: 0 },
    },
    ...over,
  });
}

describe('deck-tag-model', () => {
  const items = [
    card({ id: 'a', filePath: 'a', deck: '围城', tags: ['文学'] }),
    card({ id: 'b', filePath: 'b', deck: '围城', tags: ['文学', '经典'] }),
    card({ id: 'c', filePath: 'c', deck: '科幻', tags: ['科幻'] }),
  ];

  it('自建牌组优先，留空时回落到书名', () => {
    const own = card({ id: 'own', filePath: 'own', deck: '科幻' });
    const auto = card({ id: 'auto', filePath: 'auto' });
    expect(buildDeckTagModel(items, own).sourceDeck).toBe('围城');
    expect(buildDeckTagModel(items, own).originalDeck).toBe('科幻');
    expect(buildDeckTagModel(items, own).initialDeck).toBe('科幻');
    expect(buildDeckTagModel(items, auto).sourceDeck).toBe('围城');
    expect(buildDeckTagModel(items, auto).originalDeck).toBe('围城');
    expect(buildDeckTagModel(items, auto).initialDeck).toBe('');
  });

  it('牌组计数按生效归属算，当前牌组排最前', () => {
    const model = buildDeckTagModel(items, items[0]);
    expect(model.deckCounts.get('围城')).toBe(2);
    expect(model.deckCounts.get('科幻')).toBe(1);
    expect(model.deckChoices[0].name).toBe('围城');
    expect(model.deckChoices.map((x) => x.name)).toContain('科幻');
  });

  it('跟随来源是空串，目标牌组回落到来源牌组', () => {
    const model = buildDeckTagModel(items, items[2]);
    expect(targetDeckOf(model, '')).toBe('围城');
    expect(targetDeckOf(model, '科幻')).toBe('科幻');
    expect(targetDeckOf(model, '  科幻  ')).toBe('科幻');
  });

  it('当前牌组扣掉自己，其它牌组不扣', () => {
    const model = buildDeckTagModel(items, items[0]);
    expect(otherCountOf(model, '围城')).toBe(1);
    expect(otherCountOf(model, '科幻')).toBe(1);
    expect(otherCountOf(model, '不存在')).toBe(0);
  });

  it('脏状态只看原始牌组、标签集合和批量开关', () => {
    const model = buildDeckTagModel(items, items[0]);
    expect(deckTagDirty(model, '围城', ['文学'], false)).toBe(false);
    expect(deckTagDirty(model, '', ['文学'], false)).toBe(true);
    const model2 = buildDeckTagModel(items, items[1]);
    expect(deckTagDirty(model2, '围城', ['经典', '文学'], false)).toBe(false);
    expect(deckTagDirty(model2, '科幻', ['文学', '经典'], false)).toBe(true);
    expect(deckTagDirty(model, '围城', ['文学'], true)).toBe(true);

    const auto = card({ id: 'auto', filePath: 'auto' });
    const autoModel = buildDeckTagModel(items, auto);
    expect(deckTagDirty(autoModel, '', [], false)).toBe(false);
    expect(deckTagDirty(autoModel, '围城', [], false)).toBe(true);
    expect(deckTagDirty(autoModel, '', ['文学'], false)).toBe(true);
  });

  it('当前已跟随来源时不再重复给跟随项', () => {
    const following = card({ id: 'follow', filePath: 'follow', deck: '围城' });
    const moved = card({ id: 'moved', filePath: 'moved', deck: '科幻' });
    const auto = card({ id: 'auto', filePath: 'auto' });
    expect(offerSourceDeck(buildDeckTagModel(items, following))).toBe(false);
    expect(offerSourceDeck(buildDeckTagModel(items, moved))).toBe(true);
    expect(offerSourceDeck(buildDeckTagModel(items, auto))).toBe(false);
  });

  it('牌组名去多余空白，重名判断按整理后的全文', () => {
    expect(normalizeDeckName('  科学   史  ')).toBe('科学 史');
    expect(deckNameTaken(['围城', '科幻'], ' 围城 ')).toBe(true);
    expect(deckNameTaken(['围城', '科幻'], '围城 2')).toBe(false);
  });
});
