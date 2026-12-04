/**
 * 牌组与筛选（批 4，纯函数）。
 *
 * 几百条条目挤在「逾期/今天/未来」三列里，实际复习时常常变成「随便点一条」。
 * 牌组给的是复习时的心理单位：一门课、一本书、一个项目——各自按自己的节奏走。
 *
 * 不新造一套分类体系：牌组默认用库里已有的东西——笔记用所在文件夹，
 * 划线卡用书名。2026-11-20 起支持自建牌组（item.deck）与标签（item.tags），
 * 填了就优先用自建的，没填继续按老办法推导，老数据零迁移。
 */
import type { ReviewItem } from './data';
import { DEFAULT_W } from './fsrs';
import { DEFAULT_R_THRESHOLD, partitionQueue } from './queue';
import { isHiddenFromQueue } from './card-manager';
import { isWholeNoteCard } from './note-source';
import { t } from '../i18n/strings';

export type GroupBy = 'folder' | 'book';

/* 本地判定，不从 data.ts 引运行时函数：data 依赖 core/utils → obsidian，
   一引就进不了 node 测试环境（这个文件的逻辑本来就只是读字段）。 */
function isCardItem(item: ReviewItem): boolean {
  return item?.kind === 'card' && !!item.card;
}

/** 这条属于哪个牌组：自建牌组优先；没填则笔记=文件夹、划线卡=书名；再取不到给「未分组」 */
export function deckOf(item: ReviewItem): string {
  const own = String(item.deck ?? '').trim();
  if (own) return own;
  if (isCardItem(item)) {
    const book = String(item.card?.bookTitle ?? '').trim();
    return book || t('deck.ungrouped');
  }
  const path = String(item.filePath ?? '');
  const cut = path.lastIndexOf('/');
  if (cut <= 0) return t('deck.root');
  return path.slice(0, cut);
}

/**
 * 一条目的标签（不带 #）：自建 tags 与运行时从 Obsidian 元数据读出的标签合并去重。
 * 运行时标签由调用方传入（data 层读 metadataCache），这里只做合并，保持纯函数。
 */
export function tagsOf(item: ReviewItem, runtimeTags?: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...(item.tags ?? []), ...(item.metaTags ?? []), ...(runtimeTags ?? [])]) {
    const v = String(raw ?? '')
      .trim()
      .replace(/^#+/, '');
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

/** 一条目挂在哪些「牌组/标签」分组下（用于展示与候选汇总） */
export function decksOf(item: ReviewItem, tags?: readonly string[]): string[] {
  const out = [deckOf(item)];
  for (const t of tagsOf(item, tags)) out.push(`#${t}`);
  return out;
}

export interface Facets {
  decks: string[];
  /** 全部标签（带 # 前缀），按出现次数降序 */
  tags: string[];
  counts: Record<string, number>;
}

/** 汇总所有牌组与标签（筛选面板的候选项，按条数排序） */
export function collectFacets(items: readonly ReviewItem[], tagsByPath?: Map<string, string[]>): Facets {
  const counts: Record<string, number> = {};
  const tagCounts: Record<string, number> = {};
  for (const it of items) {
    for (const d of [deckOf(it)]) counts[d] = (counts[d] ?? 0) + 1;
    /* 标签来源两条：条目自建 tags（卡片/笔记都能有）+ 调用方按路径传入的 Obsidian 元数据标签。 */
    for (const t of tagsOf(it, tagsByPath?.get(it.filePath))) {
      const key = `#${t}`;
      tagCounts[key] = (tagCounts[key] ?? 0) + 1;
    }
  }
  const byCount = (o: Record<string, number>): string[] =>
    Object.keys(o).sort((a, b) => o[b] - o[a] || a.localeCompare(b));
  return { decks: byCount(counts), tags: byCount(tagCounts), counts };
}

export type StatusFilter =
  | 'all'
  | 'active'
  | 'overdue'
  | 'today'
  | 'future'
  | 'hidden'
  | 'suspended'
  | 'done'
  | 'missing';

export interface ItemFilter {
  /** 关键字：匹配标题、文件名、卡片原文 */
  query?: string;
  kind?: 'all' | 'note' | 'card';
  /** 牌组（文件夹），空 = 不限 */
  deck?: string;
  /** 标签（不含 #），空 = 不限；与牌组是两个独立维度 */
  tag?: string;
  /** 只看某一状态（与三区列同口径的粗筛） */
  status?: StatusFilter;
}

/** 关键字匹配：标题 / 路径 / 卡片原文 / 书名 / 章节（卡片管理器搜索框复用） */
export function matchesQuery(item: ReviewItem, q: string): boolean {
  if (!q) return true;
  const hay = [item.name, item.filePath, item.card?.text, item.card?.comment, item.card?.bookTitle, item.card?.chapterTitle, ...tagsOf(item)]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
  return hay.includes(q.toLowerCase());
}

/**
 * 按筛选条件过滤。
 *
 * 状态筛选只做粗筛（逾期 / 今天 / 未来），真正的三区列仍由 partitionQueue 决定：
 * 这里多算一遍会造出两套口径，列表与「开始本轮」迟早对不上。
 */
export function applyFilter(items: readonly ReviewItem[], filter: ItemFilter = {}): ReviewItem[] {
  const q = String(filter.query ?? '').trim();
  const kind = filter.kind ?? 'all';
  const deck = String(filter.deck ?? '').trim();
  const tag = String(filter.tag ?? '').trim().replace(/^#/, '').toLowerCase();
  const kept = items.filter((it) => {
    if (kind === 'note' && isCardItem(it) && !isWholeNoteCard(it.card)) return false;
    if (kind === 'card' && (!isCardItem(it) || isWholeNoteCard(it.card))) return false;
    if (deck) {
      if (deck.startsWith('#')) {
        /* 兼容旧调用：deck 字段里带 # 仍按标签匹配。新界面把「牌组」和「标签」
           拆成两个筛选字段，不再让同一个下拉混装两种维度。 */
        const want = deck.slice(1).trim().toLowerCase();
        if (!tagsOf(it).some((tagName) => tagName.toLowerCase() === want)) return false;
      } else if (deckOf(it) !== deck) {
        return false;
      }
    }
    if (tag && !tagsOf(it).some((tagName) => tagName.toLowerCase() === tag)) return false;
    if (!matchesQuery(it, q)) return false;
    return true;
  });
  const status = filter.status ?? 'all';
  if (status === 'all') return kept;
  /* 管理器总览的四个入口：直接看持久化字段，不借三区列。
     这样「已挂起 / 已完成 / 文件缺失 / 待复习」在任何调用路径
     （包括单测和外部读盘）都有一致口径，不会因为运行期字段缺失而空。 */
  const now = Date.now();
  if (status === 'suspended') return kept.filter((it) => !!it.suspended || isHiddenFromQueue(it, { now }));
  if (status === 'done') return kept.filter((it) => !!(it.completed || it.isCompleted));
  if (status === 'missing') return kept.filter((it) => !!it.isMissing);
  if (status === 'active') {
    return kept.filter(
      (it) => !it.completed && !it.isCompleted && !it.isMissing && !isHiddenFromQueue(it, { now })
    );
  }
  /* 隐藏筛：挂起/埋藏的条目被 queue.active() 挡在三区列外（全部落 done 桶），
     不能直接借分区结果，否则「只看隐藏」永远为空。这里按同一套纯函数判一遍。 */
  if (status === 'hidden') return kept.filter((it) => isHiddenFromQueue(it, { now }));
  /* 状态筛：借三区列的分区结果（口径单源），但两边都有坑——partitionQueue 看的是
     loadItems 预置的 isOverdue/isCompleted 运行期字段，脱离读盘路径（单测、外部调用）
     时这些字段不存在，一条都分不出来。所以先按持久化字段补一遍，再交给 partitionQueue。
     suspended / buriedUntil 一并写进 staged：active() 会读它们，漏了就会造出
     「三区列不看挂起、单测却看」的口径分叉。 */
  const staged: ReviewItem[] = kept.map((it) => ({
    ...it,
    isCompleted: !!it.isCompleted || !!it.completed,
    isOverdue:
      typeof it.isOverdue === 'boolean'
        ? it.isOverdue
        : !!it.nextReviewDate && new Date(it.nextReviewDate).getTime() <= now,
    suspended: !!it.suspended,
    buriedUntil: it.buriedUntil,
  }));
  const cols = partitionQueue(staged, DEFAULT_R_THRESHOLD, DEFAULT_W);
  const bucket = status === 'overdue' ? cols.overdue : status === 'today' ? cols.today : cols.future;
  const keys = new Set(bucket.map((i) => i.filePath));
  return kept.filter((i) => keys.has(i.filePath));
}

/** 筛选是否为空（决定要不要显示「清除」）
 *  P24：tag 是独立筛选维度，必须一起算——否则「只按标签筛」时这里报「没有筛选」，
 *  声明「筛选为空」的口径就和 applyFilter 的真实过滤行为分成了两套。 */
export function isEmptyFilter(filter: ItemFilter = {}): boolean {
  return !String(filter.query ?? '').trim() && (filter.kind ?? 'all') === 'all' && !String(filter.deck ?? '').trim() && !String(filter.tag ?? '').trim() && (filter.status ?? 'all') === 'all';
}

/** 一条筛选的人话描述（状态条上显示「筛选中：某文件夹 · #标签 · 只看划线」）
 *  P24：tag 与 deck 并列，是筛选真相的一部分；ui.ts 不再在外面临时补。 */
export function describeFilter(filter: ItemFilter = {}): string {
  const bits: string[] = [];
  if (filter.deck) bits.push(filter.deck);
  /* 下拉候选项存「#标签」，旧调用也可能存裸名：展示统一补 # 前缀 */
  const tag = String(filter.tag ?? '').trim().replace(/^#/, '');
  if (tag) bits.push(`#${tag}`);
  if (filter.kind === 'note') bits.push(t('deck.onlyNotes'));
  if (filter.kind === 'card') bits.push(t('deck.onlyCards'));
  if (filter.status && filter.status !== 'all') {
    bits.push(filter.status === 'overdue' ? t('deck.onlyOverdue') : filter.status === 'today' ? t('deck.onlyToday') : filter.status === 'hidden' ? t('deck.onlyHidden') : t('deck.onlyFuture'));
  }
  const q = String(filter.query ?? '').trim();
  if (q) bits.push(t('deck.contains', { q }));
  return bits.join(' · ');
}
