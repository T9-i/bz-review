/**
 * 「牌组与标签」弹窗的纯逻辑（2026-12-05 改版）。
 *
 * 弹窗从「下拉列表里翻到底才能新建」改成双栏面板后，候选、计数、目标牌组和
 * 脏状态都从 DOM 里抽出来，先在 node 里测清楚；DOM 只负责画和绑事件。
 * 这里的「牌组」口径沿用 deck.ts：自建 deck 优先，留空按书名 / 文件夹推导。
 */
import type { ReviewItem } from './data';
import { deckOf, tagsOf } from './deck';

export interface DeckChoice {
  name: string;
  count: number;
}

export interface DeckTagModel {
  /** 这条卡片如果「跟随来源」，最终会落到哪个牌组 */
  sourceDeck: string;
  /** 这条卡片当前实际生效的牌组 */
  originalDeck: string;
  /** 落盘的原始 deck 字段；空串表示跟随来源，不能把推导出的名字当成已保存值 */
  initialDeck: string;
  /** 打开弹窗时的标签，用来判断有没有改动 */
  initialTags: string[];
  /** 全部生效牌组的计数（当前卡片算在 originalDeck 里） */
  deckCounts: Map<string, number>;
  /** 候选顺序：当前牌组最前，其余按条数降序、同名按本地顺序 */
  deckChoices: DeckChoice[];
}

/** 去掉首尾空白并把中间连续空白压成一个空格；牌组名的唯一整理口径。 */
export function normalizeDeckName(raw: string): string {
  return String(raw ?? '').trim().replace(/\s+/g, ' ');
}

export function buildDeckTagModel(items: readonly ReviewItem[], item: ReviewItem): DeckTagModel {
  const counts = new Map<string, number>();
  for (const x of items) {
    const name = deckOf(x);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const initialDeck = String(item.deck ?? '').trim();
  const sourceDeck = deckOf({ ...item, deck: '' });
  const originalDeck = deckOf(item);

  const choices = [...counts.entries()].map(([name, count]) => ({ name, count }));
  choices.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));
  const currentAt = choices.findIndex((x) => x.name === originalDeck);
  if (currentAt > 0) {
    const [current] = choices.splice(currentAt, 1);
    choices.unshift(current);
  }

  return { sourceDeck, originalDeck, initialDeck, initialTags: tagsOf(item), deckCounts: counts, deckChoices: choices };
}

/** 弹窗里选中的 deck（空串 = 跟随来源）最终会落到哪个牌组。 */
export function targetDeckOf(model: DeckTagModel, deck: string): string {
  const own = normalizeDeckName(deck);
  return own || model.sourceDeck;
}

/**
 * 是否还需要给「跟随来源」这一项。
 * 当前本来就跟来源一致时它是个无意义的重复项；只有卡片被显式改到别的牌组，
 * 才把它作为「恢复来源」的出口露出来。原型默认状态下左栏直接从当前牌组开始。
 */
export function offerSourceDeck(model: DeckTagModel): boolean {
  return !!model.sourceDeck && model.sourceDeck !== model.originalDeck;
}

/** 当前目标牌组里除这张卡以外的数量；切到别的牌组时不扣这张卡。 */
export function otherCountOf(model: DeckTagModel, deck: string): number {
  const target = targetDeckOf(model, deck);
  const total = model.deckCounts.get(target) ?? 0;
  return target === model.originalDeck ? Math.max(0, total - 1) : total;
}

/** 标签按集合比较，顺序不同不算改动。 */
function sameTags(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  for (const x of b) if (!set.has(x)) return false;
  return true;
}

/** 只比较会落盘的字段：原始 deck、标签集合、批量开关。 */
export function deckTagDirty(
  model: DeckTagModel,
  deck: string,
  tags: readonly string[],
  bulk: boolean,
  /** 用户没动过牌组时，界面显示的是推导值，不应因此把 deck 写死落库。 */
  deckTouched = true,
): boolean {
  return (deckTouched && normalizeDeckName(deck) !== model.initialDeck) || bulk || !sameTags(tags, model.initialTags);
}

/** 新建牌组是否重名；按整理后的全文比较，大小写差异仍视为不同牌组。 */
export function deckNameTaken(names: readonly string[], name: string): boolean {
  const want = normalizeDeckName(name);
  return names.some((x) => normalizeDeckName(x) === want);
}
