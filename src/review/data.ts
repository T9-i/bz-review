/**
 * 复习数据层（ticket 16 修正版：对齐源码 DataManager，日期字段 ISO 字符串）
 * review.json：默认 `bz-review/storage/review.json`（storagePath 可改），jsonStore 读写。
 * D3 可靠写契约原语 1 收编：全部「读→改→写」事务整体入 core per-path 串行队列
 * （enqueueFileTask，键 = review.json 路径）——复习中评级、文件监控批量增删与列表操作
 * 并发写同文件时按序落盘，后写者不再用陈旧基线覆盖先写者；坏文件由 jsonFileStore
 * 留档降级（原语 3）。read/saveItems 保持无锁原语（队列内调用，勿再入队——不可重入）。
 */
import { hasMediaContent, hasOcclusionContent } from './card-input';
import { isUnderFolder, stripMdExt } from '../core/utils';
import { itemBelongsTo, notePathOfItem, renameItemKey } from './item-path';
import { TFile, type App } from 'obsidian';
import { cardTitleOf } from './card-title';
import { backupOriginal, diskReadText, enqueueFileTask, jsonFileStore, storageFile } from '../core/storage';
import { FSRS_FIRST_INTERVALS, TOTAL_STAGES } from './fsrs';
import { clipWToBounds } from './fit';
import { batchQuota, overLimitMessage, quotaBlock, QuotaExceededError, type PlanCounts } from '../data/entitlement';
import {
  fingerprintsOf,
  mergeReviewItems,
  parseReviewFile,
  reviewMeta,
  serializeReviewItems,
  stampChangedItems,
  stripRuntime,
} from './store-format';
import { tombstonesOf } from './trash';
import { notePathOfCard } from './note-source';
import { clearTrash as clearTrashStore, loadTrash, pushTrash, removeTrashKeys } from './trash-store';
import { writeDailySnapshot } from './snapshot-store';
import { notice } from '../core/notice';
import { t } from '../i18n/strings';
import { adoptCardMedia } from './media-store';

/** 复习数据文件路径（ADR-0009 共享数据路径；trim 收敛至 storageFile） */
export function getReviewFilePath(): string {
  return storageFile('review.json');
}

/** 旁挂元数据路径（版本号 + 最后写入时间；review.json 保持数组形态，旧版插件照读） */
export function getReviewMetaPath(): string {
  return storageFile('review-meta.json');
}

/**
 * 一条「划线卡」的内容（2026-11-11）。
 *
 * 复习以前只认**笔记文件**：排期表的钥匙是路径，复习就是打开那篇笔记。
 * 于是「划线 → 复习」只能先造一篇 Markdown 再排期，读十本书划八百条，库里就
 * 多八百篇一句话笔记，文件列表、搜索、图谱全被这些碎片占满。
 *
 * 所以加一类条目：内容直接躺在排期表里，复习时不打开任何文件。钥匙换成
 * `reader:<bookId>:<highlightId>` 这种**不会是真实路径**的字符串——它只需要
 * 在一个库里唯一，不需要能被 vault 解析。
 */
export interface ReviewCard {
  /** 稳定钥匙（`reader:<bookId>:<highlightId>`），同时充当 filePath */
  key: string;
  /**
   * 来源是「整篇笔记」（2026-12-04）。
   *
   * 卡片脱离原文件之后，整篇笔记与划线卡在数据层都是一张卡；靠这个标记把
   * 「这是一篇笔记」和「这是从笔记里挑的一段划线」分开，列表/筛选仍按笔记算。
   */
  wholeNote?: boolean;
  bookTitle: string;
  chapterTitle?: string;
  /** 划线原文（超长由调用方截断） */
  text: string;
  /**
   * 只给模型看的那份正文（2026-11-21）。
   *
   * 整篇笔记加入复习时，卡上 `text` 是全文（复习时看完整原文），但提示词里
   * 只塞前一段就够出题了；没有这个字段时提示词用 `text`。不参与复习展示。
   */
  aiText?: string;
  /**
   * 列表里区分「谁是谁」的简短标题（2026-11-20）。
   *
   * 同一本书同一章往往有十几张卡，光靠书名·章节根本分不清；这里按制卡方式
   * 给每张卡一个短标题：抽认卡取问句、做题卡取第一题题干、全文回忆取全文
   * （都截断）。做题卡的题目存在独立题库、卡上拿不到，所以生成后回填这个
   * 字段；抽认卡/全文卡由 cardTitleOf 直接从卡上内容派生，不必落库。
   * 纯展示字段，编辑界面不暴露给用户。
   */
  displayTitle?: string;
  /**
   * 媒体卡的正面提示（2026-12-02）：揭示前显示在图片/音频上方的一句话。
   * 与 displayTitle 分开：后者是列表里认卡用的短标题，这个是复习时要念的题面。
   */
  frontHint?: string;
  /** 用户当时的想法 */
  comment?: string;
  /** 出处链接（obsidian:// 协议串）；复习界面 2026-12-02 起不放入口，字段保留 */
  backlink?: string;
  /**
   * 笔记选段的出处：库里笔记路径 + 加入时的字符范围（review/note-source.ts）。
   * 有它才能把选中那一段重新选中；入口已撤，出处数据保留。
   */
  sourceNote?: { path: string; from: number; to: number };
  /**
   * 划线前后各一段原文（阅读器推送时带）。
   * 有它才能走「上下文卡」：把划线藏起来，凭前后文回忆。
   * 没有时退化成「出处回忆」，不假装是完整功能。
   */
  context?: { before?: string; after?: string };
  /** AI 生成的抽认卡问答（可选；没有就用内置的「提示→揭示」） */
  qa?: { q: string; a: string; at: number };
  /** 填空卡：挖空后的句子 + 各空位答案 */
  cloze?: { text: string; blanks: string[]; at: number; manual?: boolean };
  /**
   * 这张卡自己的制卡 / 复习方式（2026-11-15）。
   *
   * 以前方式只有一个全局开关，改一次全库的卡都换样；现在方式在**制卡那一刻**
   * 定下来存在卡上，每张卡各走各的（抽认卡、填空、上下文、做题、展开全文）。
   * 老卡片没有这个字段 —— `card-ai.ts` 的 `modeOfCard()` 回落到全局旧值。
   */
  mode?: 'flashcard' | 'cloze' | 'context' | 'quiz' | 'plain' | 'media' | 'occlusion';
  /**
   * 媒体卡（2026-11-20）：库内图片/音频路径，复习时真实显示/播放，不是占位文字。
   * images/audio 都是 vault 内相对路径（跟着库走）；没有时不渲染对应元素。
   */
  media?: { images?: string[]; audio?: string };
  /**
   * 图片遮挡（2026-11-20）：一张图 + 若干被遮区域。每个区域用百分比坐标
   * （0-100，相对图片尺寸），复习时盖住，点开揭示 label。移动端也能用（不依赖拖拽画框）。
   */
  occlusion?: { image: string; regions: Array<{ x: number; y: number; w: number; h: number; label: string }> };
  /** 自定义字段模板（抽认卡）：正面/背面各显示哪些预定义字段；受限，不开放手写 HTML */
  template?: { front: string[]; back: string[] };
  /**
   * 兄弟卡组标识（2026-11-20）：同一源内容生成的多张卡（反向卡/挖空拆卡）共享一个
   * groupId，同一轮复习只出一张，避免连着复习同一条内容（Anki 的 bury siblings）。
   */
  groupId?: string;
  /** 反向卡指向原卡的 key（自制反向卡）；单纯标记，排期各自独立 */
  reverseOf?: string;
  /**
   * 用户手改过（批 2）：后台自动补内容一律跳过，别把刚写的话顶掉。
   * 点「重新生成」仍可覆盖（那条路走 force）。
   */
  manual?: boolean;
}

/** 一条复习历史记录（持久化字段；旧数据可能缺 S/D 等，故都可选） */
export interface ReviewHistoryEntry {
  timestamp: string;
  stage?: number;
  rating: string;
  stability?: number;
  stabilityShort?: number;
  difficulty?: number;
  R?: number;
}

/**
 * 从 .apkg 带进来的排期（2026-12-02）。
 *
 * 只在「保留进度」时由导入层生成；字段与 ReviewItem 的排期段一一对应，
 * 不包含 id / card / filePath 这些身份字段——身份由 addCards 自己生成。
 * 历史记录只进统计，不参与 FSRS 参数拟合；stability/difficulty 是估算值。
 */
export interface ImportedSchedule {
  reviewStart?: string;
  stage?: number;
  phase?: ReviewItem['phase'];
  stability?: number;
  stabilityShort?: number;
  difficulty?: number;
  reviewHistory?: ReviewHistoryEntry[];
  totalReviews?: number;
  averageConfidence?: number;
  nextReviewDate?: string | null;
  lastReviewed?: string | null;
  lastDifficulty?: string | null;
  suspended?: boolean;
  buriedUntil?: string;
}

export interface ReviewItem {
  id: string;
  filePath: string;
  name: string;
  /**
   * 条目类型：`note` = 复习一篇笔记（缺省，老数据都是这种）；
   * `card` = 复习一条划线卡（内容在 `card` 字段里，没有文件）。
   */
  kind?: 'note' | 'card';
  /** 条目类型为 card 时的内容 */
  card?: ReviewCard;
  /**
   * 自建牌组（2026-11-20）：用户显式指定的牌组名，优先于 deckOf 的自动推导
   * （笔记=文件夹、卡片=书名）。没填就继续按老办法推导，老数据零迁移。
   */
  deck?: string;
  /**
   * 自建标签（2026-11-20）：不带 # 的标签数组。笔记类另有从 Obsidian 文件元数据
   * 读出的标签（运行时派生，见 loadItems 的 tagsFromMeta），两者合并去重后用于筛选。
   */
  tags?: string[];
  /**
   * 运行时：从 Obsidian 文件元数据读出的标签（笔记类）。不落盘、不进内容指纹，
   * 每次加载重算；标签筛选时与自建 tags 合并。见 store-format 的 RUNTIME_FIELDS。
   */
  metaTags?: string[];
  reviewStart: string; // ISO
  stage: number;
  phase: 'ladder' | 'fsrs' | 'relearn';
  /** FSRS-7：长期稳定性（= S_long）。字段名沿用 v4，下游语义升级为长期。 */
  stability: number;
  /** FSRS-7：短期稳定性（= S_short）。可选：老数据/未首次评级的条目没有，调度按 0.8·S_long 回退。 */
  stabilityShort?: number;
  difficulty: number;
  reviewHistory: ReviewHistoryEntry[];
  totalReviews: number;
  averageConfidence: number;
  nextReviewDate: string | null; // ISO
  lastReviewed: string | null; // ISO
  lastDifficulty: string | null;
  completed: boolean;
  /** 待重做（做题会话首次评级 ∈ {忘了,困难} 置位；重做通过只清标记不写 FSRS——ADR-0044） */
  pendingRedo?: boolean;
  /** 置顶/星标（ADR-0077：先于逾期队列排序、仅列表置顶、与 R 优先级互斥） */
  pinned?: boolean;
  /** 挂起：不进本轮复习队列，排期字段一律不动（卡片管理器，高级档） */
  suspended?: boolean;
  /** 挂起开始时刻（ISO）；仅用于管理页说明「已挂起几天」，恢复时清掉 */
  suspendedAt?: string;
  /** 埋藏到此刻（ISO）；到期自动回队列，坏日期当没埋（卡片管理器，高级档） */
  buriedUntil?: string;
  /** 运行时：文件在 vault 中不存在（挂起记录，列表删除线展示）；卡片类永远 false */
  isMissing?: boolean;
  // 兼容旧字段（读取时映射）
  reviewStage?: number;
  // 运行时
  file?: TFile;
  isCompleted?: boolean;
  isOverdue?: boolean;
  currentStage?: number;
  totalStages?: number;
}

/** 这条是不是划线卡（没有文件、内容在条目里） */
export function isCardItem(item: ReviewItem | null | undefined): boolean {
  return item?.kind === 'card' && !!item.card;
}

/**
 * 计划里两类各多少。免费版配额看的是**两者合计**（2026-11-20 起不再分开计数），
 * 合计口径见 entitlement.totalOf / batchQuota。
 *
 * 挂起（文件缺失）和已完成的条目照样占位——数据还在库里，只是现在不复习它。
 * 迁移进来的老数据可能早就超限，那种情况按「已满」处理：不删用户的东西，
 * 只是不能再加新的。
 */
export function planCounts(items: readonly ReviewItem[]): PlanCounts {
  let notes = 0;
  let cards = 0;
  for (const it of items) {
    if (isCardItem(it)) cards += 1;
    else notes += 1;
  }
  return { notes, cards };
}

/* 列表短标题的纯函数在 card-title.ts（不碰 obsidian，可单测）；这里原样
   再导出，既有调用方一行都不用改。 */
export { cardTitleOf } from './card-title';

/**
 * 把评级快照覆盖回当前条目（纯函数，便于回归改名场景）。
 *
 * 优先按快照里的 id 找条目：评级后若用户改了文件名，调用方手里的 filePath
 * 是旧值，只按路径找会误判「条目已删除」。找到后身份字段一律保留当前值，
 * 只回写排期/内容字段。
 */
export function applyReviewSnapshot(items: ReviewItem[], filePath: string, snapshot: Record<string, unknown>): ReviewItem | null {
  const snapshotId = typeof snapshot.id === 'string' ? snapshot.id : '';
  const it = (snapshotId ? items.find((i) => i.id === snapshotId) : undefined) ?? items.find((i) => i.filePath === filePath);
  if (!it) return null;
  const { id: _id, filePath: _filePath, name: _name, ...rest } = snapshot;
  Object.assign(it, rest);
  return it;
}

/**
 * 反向卡的正反面（2026-12-04 抽成纯函数，便于单测）。
 *
 * 机械对调：正文 = 原问题，qa = { q: 原答案, a: 原问题 }。
 * 有 AI 草稿（两面都非空）就用草稿：正面是新问题，正文（揭示后显示的那面）
 * 是新答案——复习界面揭示时渲染的是 `card.text`，不是 `qa.a`。
 */
export function reverseSidesOf(
  q: string,
  a: string,
  draft?: { q: string; a: string },
): { text: string; displayTitle: string; q: string; a: string } {
  const dq = String(draft?.q ?? '').trim();
  const da = String(draft?.a ?? '').trim();
  if (dq && da) return { text: da, displayTitle: da.slice(0, 40), q: dq, a: da };
  return { text: q, displayTitle: a.slice(0, 40), q: a, a: q };
}

export class ReviewDataManager {
  app: App;

  constructor(app: App) {
    this.app = app;
  }

  /** 加载条目（向后兼容旧字段；日期兼容 ISO 字符串与数字；非法 nextReviewDate 回退 reviewStart——见下）。
   *  走构造注入的 this.app.vault（A11 审查修复：注释如实——并非模块级 getApp）；
   *  双 dm 实例并存期（index.ensureReview 建例 / reviewApp.ensure 自持例）由各构造方保证 app 新鲜，
   *  勿在实例方法内改走模块级 getApp（会与「实例绑定自己的 vault」语义纠缠）。 */
  async loadItems(): Promise<ReviewItem[]> {
    /* 形态解析收在 store-format：旧版裸数组照常读（下次落盘自动升级），
       带 version/items 的新文件也读得动，两种形态不用在这里各写一遍。 */
    const data: unknown = await jsonFileStore<unknown>(getReviewFilePath()).read();
    /* 磁盘数据不可信：先按 ReviewItem 收窄，再逐条补派生字段（下方 finishSchedule）。 */
    const items = parseReviewFile(data).items as ReviewItem[];
    const valid: ReviewItem[] = [];

    for (const item of items) {
      /* 划线卡：没有文件可查，内容就在条目里。必须在这里分流——下面那段
         「查不到文件 → 标挂起」会把每一张卡都画成删除线、排除出队列。 */
      if (isCardItem(item)) {
        item.file = undefined;
        /* 卡片已经脱离原文件，但「文件丢没丢」仍要按它记的原始路径查一遍：
           整篇/选段卡的 sourceNote.path，或 note: 钥匙里的路径。查不到就按
           丢失处理（列表删除线、不进队列），不能因为内容在卡上就永远不算丢
           （2026-12-04 用户口径）。没有笔记出处的划线卡不查。 */
        const sourcePath = notePathOfCard(item.card);
        item.isMissing = !!sourcePath && !(this.app.vault.getAbstractFileByPath(sourcePath) instanceof TFile);
        /* 标题每次加载都按当前内容重算（2026-11-20）：老卡存的名字是「围城·第一章」，
           同章十几张全一样；现在 qa/题目/全文都在卡上（或 displayTitle 已回填），
           重算后每张卡各显示自己的那一句。
           这是**派生展示字段**：盘上旧值与本机新值不同不代表谁改过数据，所以它
           不进内容指纹（见 store-format 的 DERIVED_FIELDS）——否则每评一张旧卡都会
           误报「别的设备也改过」。 */
        item.name = cardTitleOf(item.card!);
        this.finishSchedule(item);
        valid.push(item);
        continue;
      }
      const file = this.app.vault.getAbstractFileByPath(item.filePath);
      if (!(file instanceof TFile)) {
        // 挂起记录（ticket 098）：文件不存在 → 保留条目（挂起，列表删除线展示、不计逾期、不进复习队列）
        item.file = undefined;
        item.isMissing = true;
        item.name = item.name || stripMdExt(item.filePath.split('/').pop() || '') || item.filePath;
        item.isCompleted = item.completed || false;
        item.isOverdue = false;
        item.currentStage = (item.stage ?? (item.reviewStage || 1) - 1) + 1;
        item.totalStages = TOTAL_STAGES;
        valid.push(item);
        continue;
      }
      item.file = file;
      item.name = file.basename;
      /* 笔记的 Obsidian 标签：运行时派生，不落盘（登记在 store-format 的 RUNTIME_FIELDS）。
         metadataCache 没索引到时给空数组，不阻塞加载。 */
      item.metaTags = (this.app.metadataCache.getFileCache(file)?.tags ?? []).map((t) => String(t.tag ?? '').replace(/^#/, '')).filter(Boolean);
      this.finishSchedule(item);
      valid.push(item);
    }
    return valid;
  }

  /**
   * 排期字段归一（文件类与卡片类共用）。
   *
   * 向后兼容：旧数据用 reviewStage，新数据用 stage；非法 nextReviewDate 回退
   * reviewStart（同样非法则置 null 走「待定」态）并留痕，回写条目、下次落盘自愈。
   */
  private finishSchedule(item: ReviewItem): void {
    if (item.stage === undefined) item.stage = (item.reviewStage || 1) - 1;
    if (item.stability === undefined) item.stability = 1;
    if (item.stabilityShort === undefined && item.stability > 0) item.stabilityShort = 0.8 * item.stability;
    if (item.difficulty === undefined) item.difficulty = 0.3;
    // Anki 式学习步骤：phase 字段就是权威——ladder=在步骤中，fsrs=已毕业。
    // 新卡建档 phase='ladder'；毕业写盘时置 'fsrs'。老 v4 数据没有"步骤"概念，
    // 按其 totalReviews 判断：复习过的归一到 fsrs（不重走步骤），没复习过的进步骤。
    if (item.phase === undefined || item.phase === null) {
      item.phase = ((item.totalReviews || 0) > 0 || item.lastReviewed) ? 'fsrs' : 'ladder';
    }
    // 学习步骤态的 stage 是"第几步"的内部序号（0 起），与老 v4 的 stage（0..9 爬级）不是一回事。
    // 进 ladder 时一律从第一步开始，避免老数据的 stage=1 导致第一次 Good 就"毕业"。
    if (item.phase === 'ladder' && (item.totalReviews || 0) === 0) item.stage = 0;
    const now = new Date();
    const isCompleted = item.completed || false;
    let nextReview = item.nextReviewDate ? new Date(item.nextReviewDate) : null;
    if (item.nextReviewDate && isNaN(nextReview!.getTime())) {
      const fb = item.reviewStart ? new Date(item.reviewStart) : null;
      nextReview = fb && !isNaN(fb.getTime()) ? fb : null;
      console.warn('[review] nextReviewDate 非法，回退 reviewStart：', item.filePath, String(item.nextReviewDate));
      item.nextReviewDate = nextReview ? nextReview.toISOString() : null;
    }
    const isOverdue = !!nextReview && now > nextReview && !isCompleted;
    item.isCompleted = isCompleted;
    item.isOverdue = isOverdue;
    item.currentStage = item.stage + 1;
    item.totalStages = TOTAL_STAGES;
  }

  /**
   * 保存（写前：快照 → 与磁盘现值合并 → 冲突留档 → 落盘）。
   *
   * 为什么要先读一遍盘：这份文件可能刚被另一台设备改过（Obsidian Sync / Syncthing）。
   * 直接盖上去就是「后写者通吃」，对方那几条复习记录当场消失，而且没有任何提示。
   * 现在的顺序是：
   *   1. 读磁盘现值，只给**内容真变了**的条目盖 updatedAt；
   *   2. 按 updatedAt + 回收站墓碑合并（删掉的不会被另一端的旧副本复活）；
   *   3. 有冲突就先把原文留档再弹一句人话；
   *   4. 写之前留当天第一份快照（回滚点）。
   * 运行时字段（file/isCompleted/…）由 stripRuntime 统一剥掉，不落盘。
   */
  async saveItems(items: ReviewItem[], base?: ReadonlyMap<string, string>): Promise<void> {
    const now = new Date();
    const path = getReviewFilePath();
    const raw = await diskReadText(this.app, path);
    let disk: ReviewItem[] = [];
    let diskBroken = false;
    if (raw) {
      try {
        const parsed = parseReviewFile(JSON.parse(raw));
        disk = parsed.items as ReviewItem[];
        diskBroken = parsed.broken;
      } catch {
        diskBroken = true;
      }
    }
    if (diskBroken) await backupOriginal(this.app, path, raw ?? undefined);

    const next = stampChangedItems(items.map((i) => stripRuntime(i)), disk, now);
    const tombstones = tombstonesOf(await loadTrash(this.app));
    const merged = mergeReviewItems(next, disk, { now, tombstones, base });

    if (merged.conflicts.length || merged.revived.length) {
      const saved = await backupOriginal(this.app, path, raw ?? undefined);
      notice(
        t('data.mergeNotice', { n: merged.conflicts.length + merged.revived.length }) +
          t('data.mergeDetail', { path: saved || 'CONFIG/.CORRUPT' }),
        'warning'
      );
    }

    if (raw) await writeDailySnapshot(this.app, raw, now);
    /* 主体保持数组（旧版插件读到不会当成空计划），版本号进旁挂文件。 */
    await jsonFileStore<unknown>(path).write(serializeReviewItems(merged.items));
    try {
      await jsonFileStore<unknown>(getReviewMetaPath()).write(reviewMeta(now));
    } catch (e) {
      console.warn('[review] 元数据写入失败（不影响主体数据）', e);
    }
  }

  /** 读改写事务：fn 基于磁盘现值改动，整体入 per-path 串行队列（D3 原语 1） */
  private mutate<T>(fn: (items: ReviewItem[]) => T | Promise<T>): Promise<T> {
    return enqueueFileTask(getReviewFilePath(), async () => {
      const items = await this.loadItems();
      /* 改动前的快照就是合并基准：fn 之后 items 已经变了，拿不到「原来长什么样」。
         没有它，saveItems 里那次「与磁盘现值合并」会把本机自己的改动当成远端冲突。 */
      const base = fingerprintsOf(items);
      const result = await fn(items);
      await this.saveItems(items, base);
      return result;
    });
  }

  /** 排期字段初值（笔记类与卡片类共用，免得两处各写一份、日后改一处忘一处） */
  private baseSchedule(): Omit<ReviewItem, 'filePath' | 'name'> {
    const now = new Date();
    return {
      id: `review_${now.getTime()}_${Math.random().toString(36).slice(2, 8)}`,
      reviewStart: now.toISOString(),
      stage: 0,
      // 新卡进 Anki 式学习步骤（1m/10m）；设置里关掉步骤时由 app.ts 直接按 FSRS 首次评级处理
      phase: 'ladder',
      stability: 1,
      stabilityShort: 0.8,
      difficulty: 0.3,
      reviewHistory: [],
      totalReviews: 0,
      averageConfidence: 0,
      nextReviewDate: new Date(now.getTime() + FSRS_FIRST_INTERVALS[0] * 86400000).toISOString(),
      lastReviewed: null,
      lastDifficulty: null,
      completed: false,
    };
  }

  /** 新条目构造（addItem/addItems 共用；与旧 addItem 逐字段同口径） */
  private newReviewItem(filePath: string, fileName: string): ReviewItem {
    return { ...this.baseSchedule(), filePath, name: fileName };
  }

  /** 划线卡条目构造：内容进条目，filePath 用那把稳定的钥匙 */
  private newCardItem(card: ReviewCard): ReviewItem {
    return {
      ...this.baseSchedule(),
      kind: 'card',
      card: { ...card },
      filePath: card.key,
      name: cardTitleOf(card),
    };
  }

  /**
   * 批量加入划线卡。
   *
   * 与 addItems 同一套口径：单趟 RMW、已存在跳过不抛。钥匙重复就跳过——同一段
   * 划线点两次不该排两次。
   *
   * 配额按**整批**判（2026-11-20「超一次」）：先算出这批有效新卡数，一次决策——
   * 合计已满就整批拒（rejected = 全部 incoming），没满就整批放行，哪怕加完越过
   * 20。返回 overLimitMessage 让调用方提醒「这次全进了、下次要先升级」。不再逐条截断，
   * 一次导 60 张书卡不会只落地前几张。
   */
  async addCards(
    cards: readonly ReviewCard[],
    schedules?: ReadonlyMap<string, ImportedSchedule>,
    deck?: string,
  ): Promise<{ added: number; skipped: number; rejected: number; keys: string[]; overLimitMessage: string }> {
    /* 媒体自包含（2026-12-04）：先把图片/音频复制进复习目录，卡上只存复制件路径。
       文本卡没有 media/occlusion，这里是一次同步返回，不增加写盘。 */
    const incoming = Array.isArray(cards) ? (cards as ReviewCard[]) : [];
    const owned: ReviewCard[] = [];
    for (const card of incoming) owned.push(await adoptCardMedia(this.app, card));
    return this.mutate((items) => {
      const have = new Set(items.map((i) => i.filePath));
      const counts = planCounts(items);
      const keys: string[] = [];
      let skipped = 0;
      /* Array.isArray 把 readonly ReviewCard[] 收窄成 any[]，这里显式回断言，避免 any 泄漏。 */
      const list = owned;
      /* 第一趟：去重、排空，收集这批真正要新增的卡（不改 items）。 */
      const fresh: ReviewCard[] = [];
      for (const raw of list) {
        const key = String(raw?.key ?? '').trim();
        const text = String(raw?.text ?? '').trim();
        /* 图片遮挡卡没有正文（内容就是图 + 区域），纯图/音频卡也可能没有正文 */
        const hasContent = hasOcclusionContent(raw?.occlusion) || hasMediaContent(raw?.media);
        if (!key || (!text && !hasContent) || have.has(key)) {
          skipped++;
          continue;
        }
        have.add(key);
        fresh.push({ ...raw, key, text });
      }
      /* 第二趟：一次决策整批放行或整批拒绝。 */
      const q = batchQuota(counts, fresh.length);
      const msg = q.overLimit && q.allowed ? overLimitMessage(counts, fresh.length) : '';
      if (!q.allowed) {
        return { added: 0, skipped, rejected: fresh.length, keys, overLimitMessage: msg };
      }
      for (const raw of fresh) {
        const item = this.newCardItem(raw);
        const schedule = schedules?.get(raw.key);
        if (schedule) Object.assign(item, schedule);
        if (deck) item.deck = deck;
        items.push(item);
        keys.push(raw.key);
      }
      return { added: fresh.length, skipped, rejected: 0, keys, overLimitMessage: msg };
    });
  }

  /** 卡片内容原地更新（划线改了文字 / 想法，重建抽认卡用） */
  async updateCard(key: string, patch: Partial<ReviewCard>): Promise<boolean> {
    let next = patch;
    if (patch.media || patch.occlusion) {
      const adopted = await adoptCardMedia(this.app, {
        key,
        bookTitle: '',
        text: '',
        ...patch,
      });
      next = { ...patch };
      if (patch.media) next.media = adopted.media;
      if (patch.occlusion) next.occlusion = adopted.occlusion;
    }
    return this.mutate((items) => {
      const item = items.find((i) => i.filePath === key && isCardItem(i));
      if (!item) return false;
      item.card = { ...item.card!, ...next, key: item.card!.key };
      item.name = cardTitleOf(item.card);
      return true;
    });
  }

  /**
   * 给一张抽认卡生成反向卡（问句与答案对调）。
   * 复用 Anki 导入 `#rev` 的口径：新卡 key = 原 key + '#rev'，正文=q、qa 互换；
   * 两张卡共享 groupId（同轮只出一张），反向卡 reverseOf 指向原卡。
   * 已生成过（key 已存在）则不重复；原卡没有被问答对（qa.q 空）时拒绝。
   *
   * `draft` 是 AI 改写过的正反面（2026-12-04）：给了就用它，没给就走机械对调。
   * AI 那条路在会话层先算好再传进来——这里只管落盘，不碰模型。
   */
  createReverseCard(
    key: string,
    draft?: { q: string; a: string },
  ): Promise<{ ok: boolean; message: string }> {
    return this.mutate((items) => {
      const idx = items.findIndex((i) => i.filePath === key && isCardItem(i));
      if (idx < 0) return { ok: false, message: t('data.cardMissing') };
      const orig = items[idx];
      const card = orig.card!;
      const q = String(card.qa?.q ?? '').trim();
      const a = String(card.qa?.a ?? '').trim();
      if (!q || !a) return { ok: false, message: t('data.cardNoQa') };
      const revKey = `${key}#rev`;
      if (items.some((i) => i.filePath === revKey)) return { ok: false, message: t('data.reverseExists') };
      /* 与 addItem 同口径：基础版笔记+划线合计满 50 时拒绝新增（这里用结果返回而非抛错） */
      const block = quotaBlock(planCounts(items));
      if (!block.ok) return { ok: false, message: block.message };
      const groupId = card.groupId || key;
      const sides = reverseSidesOf(q, a, draft);
      /* 原卡与反向卡都打上同一个组号，供同轮去重；不动任何排期字段 */
      items[idx] = { ...orig, card: { ...card, groupId } };
      const rev: ReviewItem = {
        ...this.newCardItem({
          key: revKey,
          bookTitle: card.bookTitle,
          chapterTitle: card.chapterTitle,
          text: sides.text,
          displayTitle: sides.displayTitle,
          comment: card.comment,
          mode: 'flashcard',
          qa: { q: sides.q, a: sides.a, at: Date.now() },
          groupId,
          reverseOf: key,
        }),
      };
      items.push(rev);
      return { ok: true, message: t('data.reverseCreated') };
    });
  }

  /** 更新卡片的自定义字段模板；传 null 清空（恢复默认抽认卡） */
  updateCardTemplate(key: string, template: { front: string[]; back: string[] } | null): Promise<boolean> {
    return this.mutate((items) => {
      const item = items.find((i) => i.filePath === key && isCardItem(i));
      if (!item || !item.card) return false;
      if (template) item.card.template = template;
      else delete item.card.template;
      return true;
    });
  }

  /**
   * 更新卡片的媒体/遮挡配置（真正的媒体卡与图片遮挡）。只动 media / occlusion / mode，
   * 排期与复习历史一律不碰。传 null 清空对应字段。
   */
  async updateCardMedia(
    key: string,
    patch: { media?: ReviewCard['media'] | null; occlusion?: ReviewCard['occlusion'] | null; mode?: ReviewCard['mode'] },
  ): Promise<boolean> {
    let media = patch.media;
    let occlusion = patch.occlusion;
    if (media || occlusion) {
      const adopted = await adoptCardMedia(this.app, {
        key,
        bookTitle: '',
        text: '',
        ...(media ? { media } : {}),
        ...(occlusion ? { occlusion } : {}),
      });
      if (media) media = adopted.media;
      if (occlusion) occlusion = adopted.occlusion;
    }
    return this.mutate((items) => {
      const item = items.find((i) => i.filePath === key && isCardItem(i));
      if (!item || !item.card) return false;
      if ('media' in patch) {
        if (media) item.card.media = media;
        else delete item.card.media;
      }
      if ('occlusion' in patch) {
        if (occlusion) item.card.occlusion = occlusion;
        else delete item.card.occlusion;
      }
      if (patch.mode) item.card.mode = patch.mode;
      return true;
    });
  }

  /**
   * 老卡迁移（2026-12-04）：把卡上指向原图/原音频的路径换成复习目录里的复制件。
   * 只在会话开始时跑一次；已经归复习管的路径直接跳过，失败保留原路径下次再试。
   * 返回真正改过的卡数。
   */
  async adoptLegacyMedia(): Promise<number> {
    const items = await this.loadItems();
    const patches = new Map<string, { media?: ReviewCard['media']; occlusion?: ReviewCard['occlusion'] }>();
    for (const item of items) {
      if (!isCardItem(item) || !item.card) continue;
      const next = await adoptCardMedia(this.app, item.card);
      if (next === item.card) continue;
      const patch: { media?: ReviewCard['media']; occlusion?: ReviewCard['occlusion'] } = {};
      if (item.card.media) patch.media = next.media;
      if (item.card.occlusion) patch.occlusion = next.occlusion;
      patches.set(item.card.key, patch);
    }
    if (!patches.size) return 0;
    await this.mutate((current) => {
      for (const item of current) {
        const card = item.card;
        const patch = card ? patches.get(card.key) : undefined;
        if (!card || !patch) continue;
        if ('media' in patch) card.media = patch.media;
        if ('occlusion' in patch) card.occlusion = patch.occlusion;
      }
    });
    return patches.size;
  }

  /**
   * 更新条目的自建分组信息（牌组 / 标签）。只动 deck / tags 两个字段，
   * 排期与复习历史一律不碰；传 undefined 表示清空对应字段（回到自动推导）。
   */
  updateItemMeta(filePath: string, patch: { deck?: string; tags?: string[] }): Promise<boolean> {
    return this.mutate((items) => {
      const item = items.find((i) => i.filePath === filePath);
      if (!item) return false;
      if ('deck' in patch) {
        const v = String(patch.deck ?? '').trim();
        if (v) item.deck = v;
        else delete item.deck;
      }
      if ('tags' in patch) {
        const list = (patch.tags ?? []).map((t) => String(t ?? '').trim()).filter(Boolean);
        if (list.length) item.tags = list;
        else delete item.tags;
      }
      return true;
    });
  }

  /** 新增条目 */
  addItem(filePath: string, fileName: string): Promise<ReviewItem> {
    return this.mutate((items) => {
      if (items.some((i) => i.filePath === filePath)) throw new Error(t('data.alreadyInReview'));
      const block = quotaBlock(planCounts(items));
      if (!block.ok) throw new QuotaExceededError(block.message);
      const newItem = this.newReviewItem(filePath, fileName);
      items.push(newItem);
      return newItem;
    });
  }

  /** 批量新增（A13/E4 审查修复：watch 存量收编等 N+1 场景——单趟 RMW，一读一写落盘）。
   *  已存在/空路径跳过不抛错；返回 { added, skipped, rejected, overLimitMessage } 供调用方通知口径。
   *
   *  配额按整批判（2026-11-20「超一次」）：与 addCards 同口径——合计已满就整批拒，
   *  没满就整批放行（哪怕加完越过 50），overLimitMessage 交给调用方提醒「下次要先升级」。 */
  addItems(
    list: Array<{ filePath: string; fileName?: string }>,
  ): Promise<{ added: number; skipped: number; rejected: number; overLimitMessage: string }> {
    return this.mutate((items) => {
      const have = new Set(items.map((i) => i.filePath));
      const counts = planCounts(items);
      let skipped = 0;
      /* 第一趟：去重、排空，收集真正要新增的笔记。 */
      const fresh: Array<{ filePath: string; name: string }> = [];
      for (const { filePath, fileName } of list) {
        if (!filePath || have.has(filePath)) {
          skipped++;
          continue;
        }
        have.add(filePath);
        const name = fileName || stripMdExt(filePath.split('/').pop() || '') || filePath;
        fresh.push({ filePath, name });
      }
      /* 第二趟：一次决策整批放行或整批拒绝。 */
      const q = batchQuota(counts, fresh.length);
      const msg = q.overLimit && q.allowed ? overLimitMessage(counts, fresh.length) : '';
      if (!q.allowed) {
        return { added: 0, skipped, rejected: fresh.length, overLimitMessage: msg };
      }
      for (const { filePath, name } of fresh) {
        items.push(this.newReviewItem(filePath, name));
      }
      return { added: fresh.length, skipped, rejected: 0, overLimitMessage: msg };
    });
  }

  /** 更新条目（按 filePath 定位 + 就地修改 + 落盘） */
  updateItem(filePath: string, updateFn: (item: ReviewItem) => void): Promise<void> {
    return this.mutate((items) => {
      const idx = items.findIndex((i) => i.filePath === filePath);
      if (idx === -1) throw new Error(t('app.itemGone'));
      updateFn(items[idx]);
    }).then(() => undefined);
  }

  /** 移除条目：原条目先进回收站（可整条恢复），再落盘 */
  removeItem(filePath: string): Promise<void> {
    return this.mutate(async (items) => {
      const removed: ReviewItem[] = [];
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i].filePath === filePath) removed.push(items.splice(i, 1)[0]);
      }
      if (removed.length) await pushTrash(this.app, removed);
    }).then(() => undefined);
  }

  /** 批量移除（A13/E4 审查修复：watch 删除确认等 N+1 场景——单趟 RMW，一读一写落盘）。
   *  同路径重复条目全数移除（与 removeItem 同语义）；未命中路径静默跳过；返回移除条数。 */
  removeItems(paths: string[]): Promise<number> {
    const set = new Set(paths);
    return this.mutate(async (items) => {
      const removed: ReviewItem[] = [];
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        /* 传进来的是笔记路径时，`note:<path>` / `note:<path>:from:to` 都算命中 */
        const notePath = notePathOfItem(item);
        if (set.has(item.filePath) || (notePath !== null && set.has(notePath))) {
          removed.push(items.splice(i, 1)[0]);
        }
      }
      if (removed.length) await pushTrash(this.app, removed);
      return removed.length;
    });
  }

  /** 撤销移出（ticket 141 通病 1）：原条目（含阶段/排期/历史）原样插回，不走 addItem 重置进度。
   *  同时摘掉回收站里的墓碑——否则下次与另一台设备合并时，它会按「已删除」被再删一次。 */
  restoreItem(item: ReviewItem): Promise<void> {
    return this.mutate((items) => {
      if (items.some((i) => i.filePath === item.filePath)) return;
      items.push(stripRuntime(item));
    })
      .then(() => removeTrashKeys(this.app, [item.filePath]))
      .then(() => undefined);
  }

  /**
   * 从回收站恢复（按钥匙批量）。
   *
   * 顺序刻意是「先写回条目、再摘墓碑」：反过来的话，写回失败就等于条目从回收站
   * 消失了却哪儿都没有——宁可暂时留着墓碑，也不能让用户白点一次。
   */
  async restoreFromTrash(keys: readonly string[]): Promise<number> {
    const want = new Set(keys);
    const entries = (await loadTrash(this.app)).filter((e) => want.has(e.key));
    if (!entries.length) return 0;
    await this.mutate((items) => {
      const have = new Set(items.map((i) => i.filePath));
      for (const e of entries) {
        if (have.has(e.key)) continue;
        items.push({ ...(e.item as ReviewItem) });
        have.add(e.key);
      }
    });
    await removeTrashKeys(this.app, entries.map((e) => e.key));
    return entries.length;
  }

  /** 清空回收站（清完就等于放弃这些条目的墓碑，另一台设备的旧副本可能被合并回来） */
  async clearTrash(): Promise<void> {
    await clearTrashStore(this.app);
  }

  /**
   * 整份写回（批 4 恢复备份用）：先留快照，再直接覆盖，不走合并。
   * 恢复是用户明确要回到某一份，用 newer-wins 合并就恢复不回去了。
   */
  async replaceAll(items: readonly ReviewItem[]): Promise<void> {
    const now = new Date();
    const raw = await diskReadText(this.app, getReviewFilePath());
    if (raw) {
      const { writeSnapshotNow } = await import('./snapshot-store');
      await writeSnapshotNow(this.app, raw, now);
    }
    await jsonFileStore<unknown>(getReviewFilePath()).write(serializeReviewItems(items));
    await jsonFileStore<unknown>(getReviewMetaPath()).write(reviewMeta(now));
  }

  /**
   * 休假顺延（批 3）：把所有条目的下次复习日期整体后移。
   * 只动日期，不动阶段与记忆参数——休假不该改变「你记住了多少」。
   */
  shiftAllNextReview(ms: number): Promise<number> {
    if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve(0);
    return this.mutate((items) => {
      let n = 0;
      for (const it of items) {
        const t = it.nextReviewDate ? new Date(it.nextReviewDate).getTime() : NaN;
        if (!Number.isFinite(t)) continue;
        it.nextReviewDate = new Date(t + ms).toISOString();
        n++;
      }
      return n;
    });
  }

  /**
   * 批量顺延（批 4b）：把选中条目的下次复习日期一起往后推。
   * 单趟 RMW：批量操作最容易写成 N 次读盘，几十条就是几十次整文件重写。
   */
  postponeItems(keys: readonly string[], days: number): Promise<number> {
    const set = new Set(keys);
    const delta = Math.max(1, Math.round(days)) * 86400000;
    return this.mutate((items) => {
      let n = 0;
      for (const it of items) {
        if (!set.has(it.filePath)) continue;
        const base = it.nextReviewDate ? new Date(it.nextReviewDate).getTime() : Date.now();
        it.nextReviewDate = new Date((Number.isFinite(base) ? base : Date.now()) + delta).toISOString();
        n++;
      }
      return n;
    });
  }

  /** 手动指定下次复习日期（批 3）：考试、出差、借书到期都靠它 */
  setNextReview(filePath: string, iso: string): Promise<boolean> {
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return Promise.resolve(false);
    return this.mutate((items) => {
      const it = items.find((i) => i.filePath === filePath);
      if (!it) return false;
      it.nextReviewDate = new Date(t).toISOString();
      return true;
    });
  }

  /**
   * 撤销评级：把条目整体还原为评级前的快照（批 2）。
   * 只覆盖快照里有的字段，不动运行时派生态；条目已被删就返回 false。
   * 身份字段（id / filePath / name）保留当前值：评级后若改过文件名，
   * 旧快照里的路径写回去会把条目指到不存在的文件。
   */
  restoreSnapshot(filePath: string, snapshot: Record<string, unknown>): Promise<boolean> {
    return this.mutate((items) => applyReviewSnapshot(items, filePath, snapshot) !== null);
  }

  getOverdueCount(items: ReviewItem[]): number {
    return items.filter((i) => i.isOverdue && !i.isCompleted).length;
  }

  /** 文件重命名时更新路径 */
  updateFilePath(oldPath: string, newPath: string, newName: string): Promise<boolean> {
    return this.mutate((items) => {
      const hits = items.filter((i) => itemBelongsTo(i, oldPath));
      if (!hits.length) return false;
      let moved = 0;
      for (const item of hits) {
        const nextKey = renameItemKey(item.filePath, oldPath, newPath);
        if (!nextKey) continue;
        if (items.some((i) => i !== item && i.filePath === nextKey)) continue;
        /* 旧版整篇条目把文件名当标题；新流程的卡标题是生成的，不跟着改 */
        if (item.filePath === oldPath) item.name = newName;
        item.filePath = nextKey;
        moved++;
      }
      return moved > 0;
    });
  }

  /**
   * 文件夹整体改名 / 移动：前缀路径下的条目一起改道（2026-12-04）。
   *
   * 旧版只处理单文件，目录改名后计划里全是旧路径：条目变删除线、从队列消失。
   * 目标路径已被另一条目占用时这一条跳过（不覆盖），其余照改；返回改动条数。
   */
  async updateFolderPath(oldFolder: string, newFolder: string): Promise<number> {
    const from = String(oldFolder ?? '').replace(/\/+$/, '');
    const to = String(newFolder ?? '').replace(/\/+$/, '');
    if (!from || from === to) return 0;
    let moved = 0;
    await this.mutate((items) => {
      for (const item of items) {
        const notePath = notePathOfItem(item);
        if (!notePath || !isUnderFolder(from, notePath)) continue;
        const nextNote = to + notePath.slice(from.length);
        const next =
          item.filePath === notePath
            ? nextNote
            : `note:${nextNote}${item.filePath.slice(notePath.length + 'note:'.length)}`;
        if (items.some((i) => i !== item && i.filePath === next)) continue;
        item.filePath = next;
        moved++;
      }
    });
    return moved;
  }
}

/** review-fit.json 契约版本：1=基础八参拟合（v4 历史档）；2=全参数拟合（v4=19 / v7=34） */
export const FIT_PARAMS_VERSION = { BASIC: 1, FULL: 2 } as const;

/** 拟合参数落盘（独立存储 review-fit.json，不覆盖 DEFAULT_W、不破坏 review.json 数组结构） */
export interface FittedParams {
  /** 拟合出的权重（FSRS-7 为 34 维；基础档只动 w[0..7]，其余为 DEFAULT_W） */
  w: number[];
  /** 拟合时间戳 ISO */
  fitAt: string;
  /** 参与拟合的样本数 */
  fitCount: number;
  /** 全参(true)还是基础八参(false)拟合 */
  full: boolean;
  /** 契约版本（issue 361）：1=基础八参；2=全 19 参数。
   *  旧八参文件无该字段 → 载入视同 1（零迁移，w 前 8 有效其余本就取 DEFAULT_W）；新拟合写入显式版本。 */
  version?: number;
}


export function getReviewFitFilePath(): string {
  return storageFile('review-fit.json');
}

export async function loadFittedParams(app: App): Promise<FittedParams | null> {
  const raw: unknown = await jsonFileStore<unknown>(getReviewFitFilePath()).read();
  if (!raw || typeof raw !== 'object') return null;
  /* 盘上文件不可信：只按「w / version 可能是什么」收窄，不把 any 带进后续判断。 */
  const data = raw as { w?: unknown; version?: unknown };
  if (!Array.isArray(data.w) || data.w.length < 8) return null;
  const w = data.w as unknown[];
  // 全参契约完整性：声称 v2 但权重不足 34 维 → 视为字段不齐（null 回退默认，与 w<8 同口径）
  if (data.version === FIT_PARAMS_VERSION.FULL && w.length < 34) return null;
  // 脏值防御（审查修复）：任一维非有限数 → 整文件视为坏档（null 回退默认，防 markReview RangeError /
  // NaN 毒化记忆曲线）；有限值逐维钳进 W_BOUNDS（与拟合落盘同界——手改文件越界值不再直灌调度）
  if (!w.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  return { ...(raw as FittedParams), w: clipWToBounds(w as number[]) };
}

export async function saveFittedParams(app: App, fit: FittedParams): Promise<void> {
  // D3 原语 1 收编：review-fit.json 拟合写同样入 per-path 串行队列（与 loadFittedParams 读竞态无关，防多端/多入口并发拟合写互踩）
  await enqueueFileTask(getReviewFitFilePath(), () => jsonFileStore<FittedParams>(getReviewFitFilePath()).write(fit));
}
