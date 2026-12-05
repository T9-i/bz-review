/* ============================================================
 * bz · 划线卡复习会话（review/card-session.ts）
 *
 * 复习一条划线卡不该打开任何文件——内容就在条目里。三种方式由复习这边
 * 定（设置里的「复习方式」），这里只管把选中的那种跑完：
 *
 *   · **抽认卡**：先给一句问句，点开看全文，再自评。问句不能等于答案——
 *     一上来给全文就是重读，看一眼点「容易」，排期直接失真。
 *   · **做题**：题库在加入计划时生成好了，这里只抽三分之一出来做。答完按
 *     正确率定难度（口径与做题冲刺同源：九成以上容易、七成以上一般……）。
 *   · **展开全文**：不碰模型，全文摆出来直接评。
 *
 * 三条共同取舍：
 *   · **答案必须一眼对得上**：全文 + 当时的想法，一个不少。
 *   · **卡住也能复习**：没配模型、题库没生成出来，退回「展开全文」，不让用户
 *     卡在空白页上。
 *   · **不碰文件**：这条链路要能在没网、没那本书的情况下跑完。
 * ============================================================ */
import type { App } from 'obsidian';
import { isCardItem, type ReviewCard, type ReviewItem } from './data';
import type { Rating } from './fsrs';
import type { CardMode } from './card-ai';
import { QUIZ_RATIO, pickCardQuestions } from './card-quiz';
import type { QuizQuestion } from './quiz-core/manager';
import { checkBlanks, renderClozeHtmlParts } from './cloze';
import { normalizeTemplate, fieldValue } from './card-template';
import { contextPromptOf } from './context';
import { clozeSlotWidth, clozeSlotWidthOf, clozeStyleOf, clozeViewOf, promptViewFor, quizViewOf, type ClozeStyle } from './card-prompt';
import { stageNum } from './render';
import { accuracyToRating } from './sprint';
import { createKindOfCard } from './manual-card';
import { ratingForKey, ratingKeys } from './keys';
import { getSettings } from '../core/settings-provider';
import { modeMetaOf, modeOfItem, queueRowsOf, switchNoticeOf, typeBucketsOf, type QueueRow } from './review-flow';
import { CardAudio } from './card-audio';
import type { TtsConfig } from '../core/tts-client';
import { AutoList } from '../core/ui/autolist';
import { SESSION_QUEUE_BATCH } from './list-window';
import { ratingName, t } from '../i18n';
import { beginNoticeMute } from '../core/notice';

/** 追加受控 HTML：DOMParser 解析后导入节点，不直接写 innerHTML/insertAdjacentHTML。 */
function appendMarkup(el: HTMLElement, html: string): void {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  el.append(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
}

/* 提示面与它的状态机住在 card-prompt.ts —— 那里不碰 obsidian 和 DOM，node 里
   能直接断言「问过之后必须有字」。此处转出，保持既有引用面不变。 */
export { promptOf, promptViewFor } from './card-prompt';

/* ==================== 听卡片：可单测的纯逻辑 ====================
   这块的 UI 都走 innerHTML 整段替换，真机点击在 node 里不好测；把「文案 / 朗读文本 /
   按钮要不要出现」抽成纯函数，测试盯住它们，渲染函数只做转义与拼接。 */
export const SPEAK_CHAR_LIMIT = 200;

export type SpeakState = 'idle' | 'loading' | 'playing';

/** 朗读按钮三态文案：准备中 / 停止 / 听这张 */
export function speakLabelOf(state: SpeakState): string {
  return state === 'loading' ? t('cs.preparing') : state === 'playing' ? t('cs.stop') : t('cs.speak');
}

/** 朗读文本：优先 AI 问答，其次划线原文；超过上限截断并标记，由调用方给一句人话 */
export function speakTextOf(
  card: { text?: string; qa?: { q?: string; a?: string } } | null | undefined,
  limit = SPEAK_CHAR_LIMIT,
): { text: string; truncated: boolean } {
  const q = String(card?.qa?.q ?? '').trim();
  const a = String(card?.qa?.a ?? '').trim();
  const full = q || a ? [q, a].filter(Boolean).join(' ') : String(card?.text ?? '').trim();
  const truncated = full.length > limit;
  return { text: truncated ? full.slice(0, limit) : full, truncated };
}

/** 喇叭按钮：未解锁只给一个点了会弹拦截文案的按钮，不给真播放入口 */
export function speakButtonHtml(allowed: boolean, state: SpeakState = 'idle'): string {
  if (!allowed) {
    return `<button type="button" class="bzrv-cs-speak is-locked" data-act="speak-locked">${t('cs.speak')}</button>`;
  }
  return `<button type="button" class="bzrv-cs-speak" data-act="speak">${speakLabelOf(state)}</button>`;
}

/** 出处那行：书名 · 章节 */
export function sourceOf(item: ReviewItem): string {
  const book = String(item.card?.bookTitle ?? '').trim();
  const chapter = String(item.card?.chapterTitle ?? '').trim();
  if (book && chapter) return `${book} · ${chapter}`;
  return book || chapter || item.name || '';
}

/**
 * 顶栏书名放不下时从中间省（体检 P19）。
 *
 * CSS 的 text-overflow: ellipsis 只保留开头，移动端会显示成
 * 「大气现象图鉴 · 第 3 章 · 高…」——章节关键词恰好被砍掉。这里只在真溢出时
 * 按「 · 」分段保留首段与末段（「大气现象图鉴…高空放电」），桌面放得下就不动。
 */
function midEllipsisSource(host: HTMLElement): void {
  const el = host.querySelector<HTMLElement>('.bzrv-cs-src');
  if (!el || !el.textContent || el.scrollWidth <= el.clientWidth + 1) return;
  const parts = el.textContent.split(/\s*·\s*/).filter(Boolean);
  if (parts.length < 3) return;
  const short = `${parts[0]}…${parts[parts.length - 1]}`;
  if (short.length < el.textContent.length) el.textContent = short;
}

/**
 * 填空 input 的宽度档（体检 P22）：按**显示宽度**分 s/m/l/xl 四档，具体宽度由
 * styles.css 的 `.bzrv-cs-slot--*` 定义（6 / 9 / 13 / 18ch）。
 *
 * 之前把「答案字符数」直接当 ch 分档：`ch` 是半角宽，6 个汉字的答案落 s 档（6ch）
 * 只能显示约 3 个字，比起修复前的 13ch 反而更窄。现在分档口径与遮掩形态同源——
 * 调 card-prompt 的 `clozeSlotWidthOf()`（全角 ×2 + 半角 ×1，再留 1ch 余量，
 * 钳在 6~20ch），按它返回的显示宽度落档，汉字不再被当成半角算。
 *
 * `reviewClozeAutoWidth` 语义在这条形态上恢复：
 *   · 开 → 每个空按自己的答案显示宽度落档（输入更顺手，代价是暴露「这个空几个字」）；
 *   · 关 → 整张卡统一取最长那个空的宽度落档（与修复前 `clozeSlotWidth()` 同口径，
 *     不按每个空自己的长度给宽度——否则等于把字数印在题面上）。
 */
type ClozeSlotSize = 's' | 'm' | 'l' | 'xl';

/** 显示宽度（ch，6~20）→ 四档；档位宽度见 styles.css 的 `.bzrv-cs-slot--*` */
function clozeSlotSizeOfWidth(width: number): ClozeSlotSize {
  if (width <= 6) return 's';
  if (width <= 9) return 'm';
  if (width <= 13) return 'l';
  return 'xl';
}

/* 标签固定、键位来自设置（批 2）：以前 1-4 写死三处，换键位只改得动一处就等于没改。
   标签每次现取 ratingName()：切语言后不必重建会话对象。 */
function ratingLabelsOf(): Array<{ value: Rating; label: string }> {
  return [
    { value: 'again', label: ratingName('again') },
    { value: 'hard', label: ratingName('hard') },
    { value: 'good', label: ratingName('good') },
    { value: 'easy', label: ratingName('easy') },
  ];
}

function ratingsWith(rawKeys: unknown): Array<{ value: Rating; label: string; key: string }> {
  const keys = ratingKeys(rawKeys);
  return ratingLabelsOf().map((r) => ({ ...r, key: keys[r.value] }));
}

export interface CardSessionOpts {
  app: App;
  host: HTMLElement;
  queue: ReviewItem[];
  /** 三种方式之一；缺省按抽认卡 */
  mode?: CardMode;
  /** 做题每轮抽多少（分母） */
  ratio?: number;
  /** 评完一条：写排期（由调用方负责落盘） */
  onRate: (item: ReviewItem, rating: Rating) => Promise<void>;
  /** 整轮走完 / 中途退出（completed=true 表示这一轮真的走完了） */
  onExit: (completed?: boolean) => void;
  /**
   * 让模型出一道问句当提示面（可选）。
   *
   * 返回 null 表示「这次没拿到」（没配 AI / 网络失败 / 回复不合格），会话
   * 退回内置提示——复习不该因为模型不可用而卡住。
   */
  ask?: (item: ReviewItem) => Promise<{ q: string; a: string } | null>;
  /** 取这张卡的题库（做题方式用；没有就降级展开全文） */
  loadQuiz?: (item: ReviewItem) => Promise<QuizQuestion[] | null>;
  /**
   * 补齐当前复习方式需要的内容（可选）。
   *
   * 内容只在「加入计划那一刻」生成过一次，用户之后改了复习方式，存量卡一张都不会补。
   * 没有这条回调时，缺内容直接降级成看原文——**不能**停在「正在准备…」，那等于把
   * 整张卡锁死（抽认卡的提示面踩过同一个坑）。
   */
  ensureContent?: (item: ReviewItem) => Promise<boolean>;
  /** 「重新生成」：重新问一次模型并覆盖卡上的内容；返回是否真的换了 */
  regenerate?: (item: ReviewItem) => Promise<boolean>;
}

/** 做题这一条的会话态 */
interface QuizRound {
  list: QuizQuestion[];
  idx: number;
  correct: number;
  wrong: number;
  /** 当前题已提交的选项下标（null = 还没提交；多选题是数组） */
  picked: number[] | null;
  /** 多选题还没提交时勾中的选项（提交后清空） */
  pending: number[];
}

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function queueRowHtml(r: QueueRow): string {
  return `<button type="button" class="bzrv-cs-qrow ${r.state}" data-jump-index="${r.no - 1}" data-tone="${r.tone}">
          <span class="bzrv-cs-qno">${r.no}</span><span class="bzrv-cs-qic">${r.icon}</span>
          <span class="bzrv-cs-qname">${esc(r.name)}</span><span class="bzrv-cs-qmode">${esc(r.label)}</span>
        </button>`;
}

export class CardSession {
  private opts: CardSessionOpts;
  private index = 0;
  private revealed = false;
  private busy = false;
  /** 已退出：await 中的评分回来后不能再改序号 / 重绘，否则退出的界面会「复活」 */
  private destroyed = false;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  /** 本次会话已经问过模型的卡（避免重画时反复请求） */
  private asked = new Set<string>();
  /** 已经拿到的问句（本会话缓存；落盘那一步由 ask 回调自己做） */
  private qCache = new Map<string, string>();
  /** 做题态；null = 还没开始/已交卷 */
  private quiz: QuizRound | null = null;
  /** 题库正在读 */
  private quizLoading = false;
  /** 这张卡没有题库（或读失败），退回展开全文 */
  private quizFallback = false;
  /** 刚点过「重新生成」，按钮上给个反馈 */
  private regenBusy = false;
  /** 填空作答态；null = 还没交卷 */
  private clozeState: { answers: string[]; results: boolean[] } | null = null;
  /** 遮掩形态：本卡已经揭开的空位下标（换卡清空；同一张卡重画不清） */
  private veilRevealed = new Set<number>();
  /** 图片遮挡：本卡已点开的区域下标（换卡清空） */
  private occlusionRevealed = new Set<number>();
  /** 工作台：上一次渲染的卡序号，用来判断「换卡了」而不是同一张重画 */
  private lastIndex = -1;
  /** 换卡时的一次性提示（同类型连做为空） */
  private notice = '';
  private noticeTimer: number | null = null;
  /** 这一轮已经为它补过内容的卡（补不到就降级，不再反复打模型） */
  private ensured = new Set<string>();
  /** 正在补内容的卡（渲染会被反复调用，在途期间不能重复发请求） */
  private ensuring = new Set<string>();
  /** 听卡片的播放器：render 用 innerHTML 整段替换，实例必须留在字段里 */
  private player = new CardAudio();
  /** 右侧本轮队列的自动加载；每次 render 重建 */
  private queueAuto: { destroy: () => void } | null = null;
  /** 会话静音：卡片复习进行中不弹普通通知（错误/警告仍放行） */
  private noticeMute: (() => void) | null = null;

  constructor(opts: CardSessionOpts) {
    this.opts = opts;
  }

  start(): void {
    this.noticeMute?.();
    this.noticeMute = beginNoticeMute();
    this.render();
    /* ESC 不在本文件私挂：会话层统一由 ui.ts 在 escManager 注册
       `bzrv-review-card-session`（priority -600，isVisible = 面板可见且会话存在），
       命中后 `stopImmediatePropagation` 会吞掉同一次 ESC 的其余监听——这里再挂一份
       本来就是死路径，且违反 esc-manager 里「禁止域内私挂 document 级 ESC」的立约。
       其它键（揭示 / 评级 / 各形态自己的动作键）仍由本监听处理。 */
    this.keyHandler = (e: KeyboardEvent): void => {
      if (this.isQuizMode() && this.quiz) {
        this.handleQuizKey(e);
        return;
      }
      // 填空 / 上下文有各自的提示面与提交动作，不能落进下面的「空格揭示」
      if (this.isClozeMode()) {
        this.handleClozeKey(e);
        return;
      }
      if (this.isContextMode()) {
        this.handleContextKey(e);
        return;
      }
      /* 遮挡：没有「空格揭示」这一步；评级键也要等所有色块点开后才生效 */
      if (this.isOcclusionMode()) {
        const item = this.current();
        const hit = item ? ratingForKey(e.key, (getSettings()).reviewRatingKeys) : null;
        if (item && hit && this.showRating(item)) {
          e.preventDefault();
          void this.rate(hit);
        }
        return;
      }
      if (!this.revealed && !this.isPlainMode()) {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          this.reveal();
        }
        return;
      }
      const hit = ratingForKey(e.key, (getSettings()).reviewRatingKeys);
      if (hit) {
        e.preventDefault();
        void this.rate(hit);
      }
    };
    document.addEventListener('keydown', this.keyHandler);
  }

  destroy(): void {
    this.destroyed = true;
    this.noticeMute?.();
    this.noticeMute = null;
    this.queueAuto?.destroy();
    this.queueAuto = null;
    if (this.keyHandler) document.removeEventListener('keydown', this.keyHandler);
    this.keyHandler = null;
    if (this.noticeTimer !== null) window.clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.player.stop();
    this.opts.host.innerHTML = '';
  }

  /** 换卡时把上一张的作答痕迹清干净：填空题输入框、做题选中项、揭示状态都不能串味 */
  private resetTransient(): void {
    this.revealed = false;
    this.quiz = null;
    this.quizLoading = false;
    this.quizFallback = false;
    this.clozeState = null;
    this.veilRevealed.clear();
    this.occlusionRevealed.clear();
  }

  /** 点右侧队列或顶部类型 tab 直接跳到那张卡（未评级的卡也允许回看） */
  private jumpTo(index: number): void {
    if (index < 0 || index >= this.opts.queue.length || index === this.index) return;
    this.player.stop();
    this.index = index;
    this.resetTransient();
    this.render();
  }

  /**
   * 当前这张卡该用哪种方式。
   *
   * 2026-11-15 起方式跟着卡走：卡上写了 `mode` 就用它，没有（老卡片）才回落到
   * 会话级的 `opts.mode`。同一轮里抽认卡和填空题可以并存——这正是用户要的
   * 「复习方式和制卡时选的一致」。
   */
  private mode(): CardMode {
    const own = this.opts.queue[this.index]?.card?.mode;
    if (own === 'quiz' || own === 'plain' || own === 'cloze' || own === 'context' || own === 'flashcard' || own === 'media' || own === 'occlusion') {
      return own;
    }
    return this.opts.mode ?? 'flashcard';
  }

  private isPlainMode(): boolean {
    return this.mode() === 'plain' || this.quizFallback;
  }

  private isQuizMode(): boolean {
    return this.mode() === 'quiz' && !this.quizFallback;
  }

  private isClozeMode(): boolean {
    return this.mode() === 'cloze';
  }

  /** 挖空卡这一帧用哪种形态（2026-12-01 设置里的全局开关，随时切） */
  private clozeStyle(): ClozeStyle {
    return clozeStyleOf((getSettings()).reviewClozeStyle);
  }

  /** 这一帧是不是「遮掩」形态（填空形态是默认） */
  private isVeilCloze(): boolean {
    return this.clozeStyle() === 'veil';
  }

  /** 这张挖空卡的各个空位是不是已经全部揭开（遮掩形态用） */
  private veilAllShown(card: ReviewCard): boolean {
    const blanks = card.cloze?.blanks ?? [];
    return blanks.length > 0 && blanks.every((_, i) => this.veilRevealed.has(i));
  }

  private isContextMode(): boolean {
    return this.mode() === 'context';
  }

  private isMediaMode(): boolean {
    return this.mode() === 'media';
  }

  private isOcclusionMode(): boolean {
    return this.mode() === 'occlusion';
  }

  private current(): ReviewItem | undefined {
    return this.opts.queue[this.index];
  }

  private reveal(): void {
    this.revealed = true;
    this.render();
  }

  private async rate(rating: Rating): Promise<void> {
    if (this.busy) return;
    const item = this.current();
    if (!item) return;
    /* 遮挡：所有色块点掉之前不给评级；其他方式各自的按钮/键盘已把门槛放在前面 */
    if (this.isOcclusionMode() && !this.showRating(item)) return;
    this.busy = true;
    let saved = true;
    try {
      await this.opts.onRate(item, rating);
    } catch {
      /* 体检 C8：写盘失败原来变成 unhandled rejection——索引不前进、界面停在
         已评级卡上，还一句提示都没有。这里收住：停在原卡、提示可重试，
         用户再点一次评级即可（busy 已复位）。 */
      saved = false;
    } finally {
      this.busy = false;
    }
    /* await 期间用户可能按 Escape 退出（已注销按键、清空 host）：不能再往下走 */
    if (this.destroyed) return;
    if (!saved) {
      this.notice = t('cs.rateSaveFailed');
      this.render();
      return;
    }
    this.index += 1;
    this.player.stop();
    this.resetTransient();
    if (this.index >= this.opts.queue.length) {
      this.destroy();
      this.opts.onExit(true);
      return;
    }
    this.render();
  }

  /**
   * 提示面用哪句话。
   *
   * 优先用卡上已经存好的 AI 问句（`card.qa`），其次用本会话刚拿到的；
   * 都没有且配了 `ask`，就去问一次——问的这段时间显示「${t('cs.preparingHint')}」，
   * 而不是先露出内置提示再换掉（那一瞬间用户已经把答案看完了）。
   */
  private promptFor(item: ReviewItem): string {
    const key = item.filePath;
    const view = promptViewFor(item, {
      asked: this.asked.has(key),
      canAsk: !!this.opts.ask,
      cached: this.qCache.get(key) ?? String(item.card?.qa?.q ?? '').trim(),
    });
    if (view.ask && this.opts.ask) {
      this.asked.add(key);
      void this.opts
        .ask(item)
        .then((res) => {
          if (res?.q) this.qCache.set(key, res.q);
        })
        .catch(() => undefined)
        .finally(() => {
          /* 拿到没拿到都要重画一次：问过之后 asked 已置位，重画时
             promptViewFor 会退回内置提示。原来这里是「拿不到就 return」，
             于是没配模型 / 模型调用失败时界面永远停在「${t('cs.preparingHint')}」，
             整张卡复习不了，控制台还一句错都不报。 */
          if (this.current()?.filePath === key) this.render();
        });
    }
    return view.text;
  }

  /** 从卡上读题库（读失败按「没有」处理，交给上层降级） */
  private async readQuiz(item: ReviewItem): Promise<QuizQuestion[] | null> {
    if (!this.opts.loadQuiz) return null;
    try {
      return await this.opts.loadQuiz(item);
    } catch {
      return null;
    }
  }

  /**
   * 做题：进会话就把题库读出来，抽好这一轮要问的几道。
   *
   * 题库为空时**先补一次**：内容只在加入计划那一刻生成过，用户之后把复习方式改成
   * 「做题」，存量卡全都没有题库——原来这里直接降级成看原文，等于选了做题也没题做。
   * 补过还没有才降级（`quizViewOf` 的 pending/fallback 口径）。
   */
  private ensureQuiz(item: ReviewItem): void {
    if (!this.isQuizMode() || this.quiz || this.quizLoading || this.quizFallback) return;
    if (!this.opts.loadQuiz) {
      this.quizFallback = true;
      this.render();
      return;
    }
    this.quizLoading = true;
    void (async () => {
      let list = await this.readQuiz(item);
      const key = item.filePath;
      // 没题 + 能补 + 这一轮还没试过 → pending（显示「${t('cs.preparingQuestions')}」并发一次请求）
      if (quizViewOf(list?.length ?? 0, !this.canEnsure(key)) === 'pending') {
        await this.ensureContentOnce(item);
        if (this.current()?.filePath !== key) return;
        list = await this.readQuiz(item);
      }
      if (this.current()?.filePath !== item.filePath) return;
      this.quizLoading = false;
      if (!list?.length) {
        this.quizFallback = true;
        this.render();
        return;
      }
      this.quiz = {
        list: pickCardQuestions(
          list,
          this.opts.ratio ?? QUIZ_RATIO,
          Math.random,
          (getSettings()).shuffleQuestions !== false,
        ),
        idx: 0,
        correct: 0,
        wrong: 0,
        picked: null,
        pending: [],
      };
      this.render();
    })();
  }

  /** 这张卡这一轮还能不能补内容（没回调 / 已在途 / 已补过 → 不能） */
  private canEnsure(key: string): boolean {
    return !!this.opts.ensureContent && !this.ensured.has(key) && !this.ensuring.has(key);
  }

  /** 补一次内容并记账；补不到（抛错 / 返回 false）也算「试过了」，不再重试 */
  private async ensureContentOnce(item: ReviewItem): Promise<void> {
    const key = item.filePath;
    if (!this.canEnsure(key) || !this.opts.ensureContent) return;
    this.ensuring.add(key);
    try {
      await this.opts.ensureContent(item);
    } catch {
      /* 补不到就降级：卡片本身还在，照常能复习 */
    } finally {
      this.ensuring.delete(key);
      this.ensured.add(key);
    }
  }

  /**
   * 填空：卡上没有挖空内容时现场补一次（改复习方式的存量卡全靠这条），
   * 补不到才降级看原文。在途期间显示「${t('cs.preparingCloze')}」，不能停在空白上。
   */
  private ensureClozeContent(item: ReviewItem): void {
    if (!this.isClozeMode()) return;
    const card = item.card;
    /* 只有「结构上根本没有挖空内容」才补。已有内容一个字都不动——用户手挖的
       空、AI 出的题面都算数，绝不能因为「看着短」就重新生成把它覆盖掉。 */
    if (!card || this.clozeHasContent(card)) return;
    const key = item.filePath;
    if (!this.canEnsure(key)) return;
    void this.ensureContentOnce(item).finally(() => {
      if (this.current()?.filePath === key) this.render();
    });
  }


  private handleQuizKey(e: KeyboardEvent): void {
    const round = this.quiz;
    if (!round) return;
    const done = round.idx >= round.list.length;
    if (done) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        void this.finishQuiz();
      }
      return;
    }
    if (round.picked === null) {
      const n = Number(e.key);
      if (n >= 1 && n <= 4) {
        e.preventDefault();
        this.pickOption(n - 1);
        return;
      }
      /* 多选题：Enter 提交已勾选的选项 */
      if ((e.key === 'Enter' || e.key === ' ') && round.pending.length) {
        e.preventDefault();
        this.submitQuizPick(round.pending);
      }
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.nextQuestion();
    }
  }

  /**
   * 填空：Enter 交卷；交卷后 1-4 评级。
   * 没有填空内容时答案已经摆出来了，直接放行评级键——不能让用户按不动。
   *
   * 遮掩形态没有「交卷」：空格 / Enter 等于「全部揭开」，揭开后 1-4 评级。
   */
  private handleClozeKey(e: KeyboardEvent): void {
    const card = this.current()?.card;
    if (!card || !this.clozeReady(card)) {
      this.rateByKey(e);
      return;
    }
    if (this.isVeilCloze()) {
      const allShown = this.veilAllShown(card);
      if (!allShown && (e.key === 'Enter' || e.key === ' ') && !e.isComposing) {
        e.preventDefault();
        this.revealAllVeil(card);
        return;
      }
      /* 与填空形态一致：一处都没揭开时评级键无效（showRating 也只在这时亮） */
      if (this.veilRevealed.size > 0) this.rateByKey(e);
      return;
    }
    if (!this.clozeState) {
      // 输入框里按 Enter 只交卷；preventDefault 掉表单默认行为。
      // 中文输入法还在选词时（isComposing）不交卷，否则「回车选词」会被当成提交。
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        this.submitCloze();
      }
      return;
    }
    this.rateByKey(e);
  }

  /** 遮掩：揭开这张卡的全部空位（点「全部揭开」或按空格 / 回车） */
  private revealAllVeil(card: ReviewCard): void {
    const blanks = card.cloze?.blanks ?? [];
    blanks.forEach((_, i) => this.veilRevealed.add(i));
    this.render();
  }

  /** 上下文：Enter 揭示；揭示后 1-4 评级 */
  private handleContextKey(e: KeyboardEvent): void {
    if (!this.revealed) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.reveal();
      }
      return;
    }
    this.rateByKey(e);
  }

  private rateByKey(e: KeyboardEvent): void {
    const hit = ratingForKey(e.key, (getSettings()).reviewRatingKeys);
    if (!hit) return;
    e.preventDefault();
    void this.rate(hit);
  }

  private pickOption(i: number): void {
    const round = this.quiz;
    if (!round || round.picked !== null) return;
    const q = round.list[round.idx];
    if (!q || i < 0 || i >= q.options.length) return;
    /* 多选题（正确项 2 个以上）：先勾选，点「提交答案」再判分。
       单选题维持老交互：点一下当场判对错。 */
    if (q.correctIndices.length > 1) {
      const at = round.pending.indexOf(i);
      if (at >= 0) round.pending.splice(at, 1);
      else round.pending.push(i);
      this.render();
      return;
    }
    this.submitQuizPick([i]);
  }

  /** 交这一题：picked 与正确答案集合完全一致才算对 */
  private submitQuizPick(picked: readonly number[]): void {
    const round = this.quiz;
    if (!round || round.picked !== null) return;
    const q = round.list[round.idx];
    if (!q || !picked.length) return;
    const got = Array.from(new Set(picked)).sort((a, b) => a - b);
    const want = q.correctIndices.slice().sort((a, b) => a - b);
    round.picked = got;
    if (got.length === want.length && got.every((v, i) => v === want[i])) round.correct += 1;
    else round.wrong += 1;
    round.pending = [];
    this.render();
  }

  private nextQuestion(): void {
    const round = this.quiz;
    if (!round) return;
    round.idx += 1;
    round.picked = null;
    round.pending = [];
    this.render();
  }

  /** 交卷：按正确率定难度，口径与做题冲刺同源 */
  private async finishQuiz(): Promise<void> {
    const round = this.quiz;
    if (!round) return;
    const total = round.correct + round.wrong;
    const acc = total ? Math.round((round.correct / total) * 100) : 0;
    await this.rate(accuracyToRating(acc));
  }

  /** 交填空卷：按 data-slot 收答案，逐空判分后整页重画（答案与对错都留在状态里） */
  private submitCloze(): void {
    if (this.clozeState) return;
    const card = this.current()?.card;
    if (!card?.cloze || !this.clozeReady(card)) return;
    const answers: string[] = [];
    this.opts.host.querySelectorAll<HTMLInputElement>('input.bzrv-cs-slot').forEach((el) => {
      const n = Number(el.dataset.slot);
      if (Number.isFinite(n) && n >= 1) answers[n - 1] = el.value;
    });
    const { results } = checkBlanks(card.cloze, answers, {
      ignorePunctuation: getSettings().reviewClozePunctFilter === true,
    });
    this.clozeState = { answers, results };
    this.render();
  }

  /** 结构上有没有挖空内容（文字 + 连续编号 + 答案数对得上） */
  private clozeHasContent(card: ReviewCard): boolean {
    const text = String(card?.cloze?.text ?? '');
    const blanks = card?.cloze?.blanks;
    if (!text.trim() || !Array.isArray(blanks) || !blanks.length) return false;
    if (blanks.some((b) => !String(b ?? '').trim())) return false;
    const nums = [...text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    return nums.length === blanks.length && nums.every((n, i) => n === i + 1);
  }

  /** 这张卡有没有可用的填空内容（结构完整就考，不再拿「像不像残句」判死） */
  private clozeReady(card: ReviewCard): boolean {
    return this.clozeHasContent(card);
  }

  private async regenerate(): Promise<void> {
    if (!this.opts.regenerate || this.regenBusy) return;
    const item = this.current();
    if (!item) return;
    this.regenBusy = true;
    this.render();
    try {
      const ok = await this.opts.regenerate(item);
      if (ok) {
        this.qCache.delete(item.filePath);
        this.asked.delete(item.filePath);
        this.quiz = null;
        this.quizFallback = false;
        this.revealed = false;
        this.clozeState = null;
        this.veilRevealed.clear();
        this.occlusionRevealed.clear();
        // 重生成后卡上的内容变了：把最新那条换进来
        const card = item.card ?? ({} as ReviewCard);
        if (card.key) this.qCache.delete(card.key);
      }
    } finally {
      this.regenBusy = false;
      this.render();
    }
  }

  // ==================== 渲染 ====================

  private render(): void {
    if (this.destroyed) return;
    this.queueAuto?.destroy();
    this.queueAuto = null;
    const host = this.opts.host;
    const item = this.current();
    if (!item || !isCardItem(item)) {
      this.destroy();
      this.opts.onExit(false);
      return;
    }
    const total = this.opts.queue.length;
    const mode = this.mode();
    const meta = modeMetaOf(mode);
    /* 手动创建的卡（创建面板产出的 manual:/media:/occl: 三种钥匙）：顶栏不摆
       「手动创建」当出处，改挂一个小标签，出处留给真正的书（体检 P19）。 */
    const manualCard = createKindOfCard(item.card) !== null;
    const buckets = typeBucketsOf(this.opts.queue);
    const rows = queueRowsOf(this.opts.queue, item.filePath);

    /* 换卡判定：首次进入不提示；跨卡才提示，同一张重画（揭示/交卷）不提示。
       这样「${t('cs.showAnswer')}」不会把「已切换到…」又弹一遍。 */
    const isNew = this.lastIndex !== this.index;
    if (isNew) this.player.stop();
    let notice = this.notice;
    this.notice = '';
    if (isNew && this.lastIndex >= 0) {
      const prev = this.opts.queue[this.lastIndex];
      notice = switchNoticeOf(prev ? modeOfItem(prev) : mode, mode) || notice;
    }
    this.lastIndex = this.index;

    const compactExit = document.body.classList.contains('is-mobile');
    const tabs = buckets
      .map(
        (b) =>
          `<button type="button" class="bzrv-cs-tab${b.mode === mode ? ' is-on' : ''}" data-jump-mode="${b.mode}"><span>${esc(b.label)}</span><b>${b.count}</b></button>`,
      )
      .join('');
    const bars = buckets
      .map(
        (b) =>
          `<i data-tone="${b.tone}" style="width:${((b.count / total) * 100).toFixed(1)}%"></i>`,
      )
      .join('');
    const legend = buckets
      .map(
        (b) =>
          `<span class="lg" data-tone="${b.tone}"><i></i>${esc(b.label)} <b>${b.count}</b></span>`,
      )
      .join('');
    /* 队列只画当前卡附近的一窗：换卡后当前行仍在视口里，不会永远停在
       第 1 行；窗口之后继续滚到底加载。 */
    const currentAt = rows.findIndex((r) => r.path === item.filePath);
    const windowStart =
      currentAt >= SESSION_QUEUE_BATCH
        ? Math.max(0, currentAt - Math.floor(SESSION_QUEUE_BATCH / 2))
        : 0;
    const firstRows = rows.slice(windowStart, windowStart + SESSION_QUEUE_BATCH);
    const queueStart = windowStart + firstRows.length;
    const queueRows = firstRows.map(queueRowHtml).join('');
    const queueMore =
      queueStart < rows.length ? `<div class="bzrv-auto-sentinel" data-cs-qsentinel></div>` : '';

    const markup = `
      <div class="bzrv-cs" role="group" data-tone="${meta.tone}"><span class="bzrv-sr-only">${t('cs.highlightReviewSr')}</span>
        <div class="bzrv-cs-top">
          <span class="bzrv-cs-brand">${t('cs.review')}</span>
          ${
            manualCard
              ? `<span class="bzrv-cs-src"><span class="bzrv-q-tag is-kind-card">${t('cs.manualCreated')}</span></span>`
              : `<span class="bzrv-cs-src">${esc(sourceOf(item))}</span>`
          }
          <span class="bzrv-cs-stage-label">${esc(stageNum(item))}</span>
          <button type="button" class="bzrv-btn bzrv-cs-exit" data-act="exit"${compactExit ? ' style="height:26px;min-height:26px;min-width:48px;padding:0 10px;font-size:13px;line-height:1.35;border-radius:7px"' : ''}><span class="bzrv-sr-only">${t('cs.exitSr')}</span>${t('cs.exit')}</button>
        </div>
        <div class="bzrv-cs-tabs">${tabs}</div>
        <div class="bzrv-cs-grid">
          <div class="bzrv-cs-stage">
            <div class="bzrv-cs-card${isNew ? ' is-entering' : ''}" data-tone="${meta.tone}">
              <div class="bzrv-cs-card-top">
                <span class="bzrv-cs-mode"><span class="bzrv-cs-mode-ic">${meta.icon}</span>${esc(meta.label)}</span>
                <span class="bzrv-cs-sp"></span>
                <span class="bzrv-cs-pos">${this.index + 1} / ${total}</span>
              </div>
              <div class="bzrv-cs-body">${this.bodyHtml(item)}</div>
              <div class="bzrv-cs-actions">${this.actionHtml(item)}</div>
              ${this.footActionsHtml()}
            </div>
            <div class="bzrv-cs-foot">${
              this.showRating(item) ? this.ratingHtml() : `<span class="bzrv-cs-hint">${this.footHintHtml()}</span>`
            }</div>
          </div>
          <aside class="bzrv-cs-side">
            <div class="bzrv-cs-sec-t">${t('cs.typeDist')}</div>
            <div class="bzrv-cs-dist">${bars}</div>
            <div class="bzrv-cs-legend">${legend}</div>
            <div class="bzrv-cs-sec-t">${t('cs.roundQueue')}</div>
            <div class="bzrv-cs-qlist" data-cs-qhost>${queueRows}</div>${queueMore}
            <div class="bzrv-cs-meta">
              <div><span>${t('cs.metaMode')}</span><b>${esc(meta.label)}</b></div>
              <div><span>${t('cs.metaStage')}</span><b>${esc(stageNum(item))}</b></div>
              <div><span>${t('cs.metaSource')}</span><b>${esc(sourceOf(item))}</b></div>
            </div>
          </aside>
        </div>
        ${notice ? `<div class="bzrv-cs-notice" role="status">${esc(notice)}</div>` : ''}
      </div>`;
    const parsed = new DOMParser().parseFromString(markup, 'text/html');
    /* replaceChildren 会先清空再插入：中间那一瞬滚动容器高度归零，scrollTop 被
       浏览器夹回 0，点一下遮掩/交个卷就跳回顶部（2026-12-04 用户反馈，第三次）。
       重画前后把两个滚动区的位置搬回去，DOM 重建不再等于「回到开头」。 */
    const prevStage = host.querySelector<HTMLElement>('.bzrv-cs-stage');
    const prevSide = host.querySelector<HTMLElement>('.bzrv-cs-side');
    const stageTop = prevStage?.scrollTop ?? 0;
    const sideTop = prevSide?.scrollTop ?? 0;
    host.replaceChildren(...Array.from(parsed.body.childNodes, (n) => document.importNode(n, true)));
    if (stageTop) {
      const next = host.querySelector<HTMLElement>('.bzrv-cs-stage');
      if (next) next.scrollTop = stageTop;
    }
    if (sideTop) {
      const next = host.querySelector<HTMLElement>('.bzrv-cs-side');
      if (next) next.scrollTop = sideTop;
    }
    /* 体检 P19：移动端顶栏放不下「书名 · 章节」时改成中段省略（只在真溢出时动，
       桌面不受影响；手动卡挂的是标签，没有分段符，这里自然跳过）。 */
    midEllipsisSource(host);
    if (queueStart < rows.length) {
      const qHost = host.querySelector<HTMLElement>('[data-cs-qhost]');
      const qSentinel = host.querySelector<HTMLElement>('[data-cs-qsentinel]');
      if (qHost && qSentinel) {
        this.queueAuto = new AutoList({
          host: qHost,
          sentinel: qSentinel,
          items: rows,
          start: queueStart,
          batch: SESSION_QUEUE_BATCH,
          render: (slice) => {
            appendMarkup(qHost, slice.map(queueRowHtml).join(''));
          },
        });
      }
    }

    if (notice) {
      const key = item.filePath;
      if (this.noticeTimer !== null) window.clearTimeout(this.noticeTimer);
      this.noticeTimer = window.setTimeout(() => {
        this.noticeTimer = null;
        if (this.destroyed || this.current()?.filePath !== key) return;
        /* 只摘提示条，不整段 render：render 会 replaceChildren 重建 DOM，
           把换卡提示 1.8 秒内用户填了、还没交卷的填空输入值清掉 */
        this.opts.host.querySelector('.bzrv-cs-notice')?.remove();
      }, 1800);
    }
    this.bind(host);
    this.ensureQuiz(item);
    this.ensureClozeContent(item);
  }

  /** 正文：${t('cs.showAnswer')}那一段（全文 + 想法），三种方式共用。 */
  private answerHtml(card: ReviewCard): string {
    const idea = String(card.comment ?? '').trim();
    return `<blockquote class="bzrv-cs-text">${esc(card.text)}</blockquote>
      ${idea ? `<p class="bzrv-cs-idea">${esc(idea)}</p>` : ''}`;
  }

  /** 自定义字段模板：正面按 front 字段渲染，揭示后按 back 字段渲染 */
  private templateBodyHtml(card: ReviewCard): string {
    const tpl = normalizeTemplate(card.template as never);
    if (!tpl) return this.answerHtml(card);
    const renderFields = (keys: readonly string[]): string =>
      keys
        .map((k) => {
          if ((k === 'image' || k === 'audio') && card.media) {
            if (k === 'image') {
              return (card.media.images ?? [])
                .map((p) => this.vaultUrl(p))
                .filter((u): u is string => !!u)
                .map((u) => `<img class="bzrv-cs-media-img" src="${esc(u)}" alt="${t('cs.imgAlt')}">`)
                .join('');
            }
            const u = card.media.audio ? this.vaultUrl(card.media.audio) : null;
            return u ? `<audio class="bzrv-cs-media-audio" controls src="${esc(u)}"></audio>` : '';
          }
          const value = fieldValue(card, k as never);
          return value ? `<p class="bzrv-cs-tpl-field">${esc(value)}</p>` : '';
        })
        .join('');
    const front = renderFields(tpl.front);
    const back = renderFields(tpl.back);
    return `<div class="bzrv-cs-tpl">${front || `<p class="bzrv-cs-prompt">${t('cs.tplEmpty')}</p>`}${
      this.revealed ? `<div class="bzrv-cs-tpl-back">${back || this.answerHtml(card)}</div>` : ''
    }</div>`;
  }

  /** 库内文件路径 → 可显示的 URL（Obsidian 的 app:// 协议，图片/音频都能用） */
  private vaultUrl(path: string): string | null {
    const raw = String(path ?? '').trim();
    if (!raw) return null;
    try {
      const file = this.opts.app.vault.getAbstractFileByPath(raw);
      if (!file) return null;
      return this.opts.app.vault.getResourcePath(file as never);
    } catch {
      return null;
    }
  }

  /** 媒体卡：提示面就把图片/音频摆出来，揭示后再给原文与想法 */
  private mediaBodyHtml(card: ReviewCard): string {
    const media = card.media;
    const images = (media?.images ?? [])
      .map((p) => this.vaultUrl(p))
      .filter((u): u is string => !!u)
      .map((u) => `<img class="bzrv-cs-media-img" src="${esc(u)}" alt="${t('cs.imgAlt')}">`)
      .join('');
    const audioUrl = media?.audio ? this.vaultUrl(media.audio) : null;
    const audio = audioUrl ? `<audio class="bzrv-cs-media-audio" controls src="${esc(audioUrl)}"></audio>` : '';
    /* 体检 P7：图片和音频是并列的两样东西，用 || 会让有图时的音频被短路掉。 */
    const mediaHtml = images + audio;
    if (!mediaHtml) {
      return `<p class="bzrv-cs-prompt">${t('cs.noMedia')}</p>${this.answerHtml(card)}`;
    }
    /* 正面提示（可选）：揭示前显示在媒体上方 */
    const hint = String(card.frontHint ?? '').trim();
    const prompt = !this.revealed && hint ? `<p class="bzrv-cs-prompt">${esc(hint)}</p>` : '';
    return `<div class="bzrv-cs-media">${prompt}${mediaHtml}${this.revealed ? this.answerHtml(card) : ''}</div>`;
  }

  /**
   * 图片遮挡：色块只盖图片，点一块就消失露出原图；块上的字是可选的回忆提示。
   * 全部点开后 footer 才换成难度选择，避免没看完就评分。
   */
  private occlusionBodyHtml(card: ReviewCard): string {
    const occl = card.occlusion;
    const url = occl?.image ? this.vaultUrl(occl.image) : null;
    if (!url || !occl?.regions?.length) {
      return `<p class="bzrv-cs-prompt">${t('cs.noOcclusion')}</p>${this.answerHtml(card)}`;
    }
    const allShown = occl.regions.every((_, i) => this.occlusionRevealed.has(i));
    const regions = occl.regions
      .map((r, i) => {
        if (this.occlusionRevealed.has(i)) return '';
        const style = `left:${Number(r.x) || 0}%;top:${Number(r.y) || 0}%;width:${Number(r.w) || 0}%;height:${Number(r.h) || 0}%`;
        const hint = String(r.label ?? '').trim();
        const hintHtml = hint ? `<span class="bzrv-cs-occl-label">${esc(hint)}</span>` : '';
        return `<div class="bzrv-cs-occl-region" role="button" tabindex="0" data-region="${i}" style="${style}"><span class="bzrv-sr-only">${esc(t('cs.occlRegion', { n: i + 1 }))}</span><span class="bzrv-cs-occl-no" aria-hidden="true">${i + 1}</span>${hintHtml}</div>`;
      })
      .join('');
    return `<div class="bzrv-cs-occl">
      <div class="bzrv-cs-occl-stage">
        <img class="bzrv-cs-occl-img" src="${esc(url)}" alt="${t('cs.occlusionAlt')}">
        <div class="bzrv-cs-occl-layer">${regions}</div>
      </div>
      ${allShown ? '' : `<p class="bzrv-cs-occl-hint">${t('cs.occlHint')}</p>`}
    </div>`;
  }

  private bodyHtml(item: ReviewItem): string {
    const card = item.card!;
    if (this.isPlainMode()) return this.answerHtml(card);

    if (this.isQuizMode()) {
      const round = this.quiz;
      if (!round) {
        return `<p class="bzrv-cs-prompt is-loading">${
          this.quizFallback ? t('cs.noBank') : t('cs.preparingQuestions')
        }</p>`;
      }
      if (round.idx >= round.list.length) return this.quizSummaryHtml(round);
      const q = round.list[round.idx];
      const picked = round.picked;
      const multi = q.correctIndices.length > 1;
      const labels = ['A', 'B', 'C', 'D'];
      const options = q.options
        .map((opt, i) => {
          /* 复用做题家的选项样式（quiz-option-btn + correct/wrong/selected）：同一种
             交互不必再造一套配色，用户在两处看到的选择题长得一样才不会犹豫。 */
          let cls = 'quiz-option-btn bzrv-cs-opt';
          if (picked !== null) {
            if (q.correctIndices.includes(i)) cls += ' correct';
            else if (picked.includes(i)) cls += ' wrong';
          } else if (multi && round.pending.includes(i)) {
            cls += ' selected';
          }
          /* 模型给的选项常自带「A. 」序号。再加一层就成了「AA. 」，所以有就不重复加 */
          const labeled = /^[A-Da-d][.、)．\s]/.test(opt);
          const mark = labeled ? '' : `<span class="bzrv-cs-opt-i">${labels[i] ?? i + 1}</span>`;
          return `<button type="button" class="${cls}" data-opt="${i}"${
            picked !== null ? ' disabled' : ''
          }>${mark}<span class="bzrv-cs-opt-t">${esc(opt)}</span></button>`;
        })
        .join('');
      const explain =
        picked !== null && q.explain ? `<p class="bzrv-cs-explain">${esc(q.explain)}</p>` : '';
      return `
        <div class="bzrv-cs-quiz-head">${t('cs.quizHead', { i: round.idx + 1, n: round.list.length })}</div>
        <p class="bzrv-cs-question">${esc(q.question)}</p>
        <div class="bzrv-cs-options">${options}</div>
        ${explain}`;
    }

    if (this.isClozeMode()) return this.clozeBodyHtml(item);
    if (this.isContextMode()) return this.contextBodyHtml(card);
    if (this.isMediaMode()) return this.mediaBodyHtml(card);
    if (this.isOcclusionMode()) return this.occlusionBodyHtml(card);
    if (card.template && !this.isQuizMode()) return this.templateBodyHtml(card);

    const prompt = this.promptFor(item);
    return `
      <p class="bzrv-cs-prompt${prompt ? '' : ' is-loading'}">${prompt ? esc(prompt) : t('cs.preparingHint')}</p>
      ${this.revealed ? this.answerHtml(card) : ''}`;
  }

  /**
   * 填空：提示面只给挖空后的句子；交卷后逐空标对错、补上正确答案，再揭示原文。
   * 没有挖空内容时先显示「${t('cs.preparingCloze')}」（同时后台补一次），补不到才摊开原文——
   * 复习不能停在一张空白卡片上。
   */
  private clozeBodyHtml(item: ReviewItem): string {
    const card = item.card!;
    const attempted = this.ensured.has(item.filePath) || !this.opts.ensureContent;
    const view = clozeViewOf(this.clozeReady(card), attempted);
    if (view === 'pending') {
      return `<p class="bzrv-cs-prompt is-loading">${t('cs.preparingCloze')}</p>`;
    }
    if (view === 'fallback') {
      return `<p class="bzrv-cs-prompt">${t('cs.noCloze')}</p>${this.answerHtml(card)}`;
    }
    /* 2026-12-01：设置里选了「遮掩」就走另一种形态——整句可见、空位盖住点开 */
    if (this.isVeilCloze()) return this.clozeVeilHtml(card);
    const text = String(card.cloze!.text);
    const blanks = card.cloze!.blanks;
    const state = this.clozeState;
    const answers = state?.answers ?? [];
    const results = state?.results ?? [];
    /* 体检 P22：宽度不再写内联 ch（原来固定约 4 字宽，长答案输入时看不全）。
       按答案的**显示宽度**分四档 class（s/m/l/xl），宽度交给 styles.css。
       autoWidth 开 → 每空按自己的答案宽度；关 → 整张卡统一取最长空的宽度
       （与修复前 clozeSlotWidth 同口径，不暴露每个空几个字）。遮掩形态的
       宽度仍按 card-prompt 的口径走，逻辑没动。 */
    const autoWidth = getSettings().reviewClozeAutoWidth === true;
    const uniformSize = clozeSlotSizeOfWidth(clozeSlotWidth(blanks));
    const pieces = renderClozeHtmlParts(text)
      .map((part) => {
        if (part.kind === 'text') return esc(part.value);
        const i = part.index - 1;
        const cls = state ? (results[i] ? ' is-ok' : ' is-bad') : '';
        const value = state ? esc(answers[i] ?? '') : '';
        const locked = state ? ' readonly' : '';
        const size = autoWidth
          ? clozeSlotSizeOfWidth(clozeSlotWidthOf(blanks[i] ?? ''))
          : uniformSize;
        return `<span class="bzrv-cs-slot-n">${part.index}</span><input type="text" class="bzrv-cs-slot bzrv-cs-slot--${size}${cls}" data-slot="${part.index}" inputmode="text" autocomplete="off" value="${value}"${locked}>`;
      })
      .join('');
    if (!state) {
      return `<p class="bzrv-cs-cloze-hint">${t('cs.clozeHint')}</p>
        <p class="bzrv-cs-cloze">${pieces}</p>`;
    }
    /* 2026-12-03：对答案要显示全部空位，不再只列答错的——用户按它复习时，
       答对的空也要能核对答案；绿色 ✓ / 红色 ✗ 区分结果。 */
    const answerRows = blanks
      .map((want, i) => {
        const ok = results[i] === true;
        return `<p class="bzrv-cs-slot-ans ${ok ? 'is-ok' : 'is-bad'}"><span class="bzrv-cs-slot-ans-mark" aria-hidden="true">${ok ? '✓' : '✗'}</span>${t('cs.blankAnswer', { n: i + 1, answer: esc(want) })}</p>`;
      })
      .join('');
    const right = results.filter(Boolean).length;
    const allOk = right === blanks.length;
    return `<p class="bzrv-cs-cloze-hint">${t('cs.clozeHint')}</p>
      <p class="bzrv-cs-cloze">${pieces}</p>
      <div class="bzrv-cs-slot-answers">${answerRows}</div>
      <p class="bzrv-cs-cloze-result${allOk ? ' is-ok' : ''}">${
        allOk ? t('cs.allRight') : `${t('cs.partRight', { right, total: blanks.length })}`
      }</p>
      ${this.answerHtml(card)}`;
  }

  /**
   * 遮掩形态（2026-12-01）：整句照常显示，空位盖成灰块，点一下揭开。
   *
   * 遮块揭开前不放答案；默认宽度统一取最长那个空的宽度（clozeSlotWidth），
   * 不给输入框，也不提前把「这个空几个字」印在题面上。用户打开「空位按答案
   * 长度伸缩」后，遮块也按各自答案长度给最小宽度，代价同样是暴露字数。
   * 全部揭开后把原文一并摆出来，与填空交卷后的收尾一致。评级的门槛是
   * 「至少揭开一个」，由 showRating 把关。
   */
  private clozeVeilHtml(card: ReviewCard): string {
    const text = String(card.cloze!.text);
    const blanks = card.cloze!.blanks;
    const allShown = this.veilAllShown(card);
    /* 默认遮块统一取最长那个的宽度：揭开前 DOM 里不放答案，宽度也就不能按每个
       答案自己算，否则等于把「这个空几个字」印在题面上（与填空 slot 同理）。
       打开「空位按答案长度伸缩」后按各自答案算，与填空形态共用同一个开关。 */
    const uniformWidth = clozeSlotWidth(blanks);
    const autoWidth = getSettings().reviewClozeAutoWidth === true;
    const pieces = renderClozeHtmlParts(text)
      .map((part) => {
        if (part.kind === 'text') return esc(part.value);
        const i = part.index - 1;
        const shown = this.veilRevealed.has(i);
        const answer = shown ? `<span class="bzrv-cs-veil-t">${esc(blanks[i] ?? '')}</span>` : '';
        const width = autoWidth ? clozeSlotWidthOf(blanks[i] ?? '') : uniformWidth;
        return `<button type="button" class="bzrv-cs-veil${shown ? ' is-open' : ''}" data-veil="${i}" style="--bzrv-veil-w: ${width}ch"><span class="bzrv-sr-only">${t('cs.veilBlankSr', { n: part.index })}</span>${answer}</button>`;
      })
      .join('');
    return `<p class="bzrv-cs-cloze-hint">${t('cs.veilHint')}</p>
      <p class="bzrv-cs-cloze is-veil">${pieces}</p>
      ${allShown ? this.answerHtml(card) : ''}`;
  }

  /**
   * 上下文：先给前后文（或当时的想法/出处），划线藏起来；揭示后接原文。
   * 判断与文案都在 context.ts，这里只负责排版与转义。
   */
  private contextBodyHtml(card: ReviewCard): string {
    const prompt = contextPromptOf(card);
    let core: string;
    if (prompt.real) {
      core = `${prompt.before ? `<p class="bzrv-cs-ctx-side is-before">${esc(prompt.before)}</p>` : ''}
        <div class="bzrv-cs-ctx-hole">${t('cs.ctxHole')}</div>
        ${prompt.after ? `<p class="bzrv-cs-ctx-side is-after">${esc(prompt.after)}</p>` : ''}`;
    } else if (prompt.hint) {
      core = `<p class="bzrv-cs-hint">${t('cs.ctxIdea')}</p>
        <blockquote class="bzrv-cs-ctx-hint">${esc(prompt.hint)}</blockquote>`;
    } else {
      core = `${prompt.where ? `<p class="bzrv-cs-prompt">${esc(prompt.where)}</p>` : ''}
        <p class="bzrv-cs-hint">${t('cs.ctxRecall')}</p>`;
    }
    return `<div class="bzrv-cs-ctx">
        <p class="bzrv-cs-prompt">${esc(prompt.lead)}</p>
        ${core}
      </div>
      ${this.revealed ? this.answerHtml(card) : ''}`;
  }

  private quizSummaryHtml(round: QuizRound): string {
    const total = round.correct + round.wrong;
    const acc = total ? Math.round((round.correct / total) * 100) : 0;
    const rating = accuracyToRating(acc);
    return `
      <div class="bzrv-cs-quiz-done">
        <p class="bzrv-cs-quiz-acc">${t('cs.quizRight', { right: round.correct, total })}</p>
        <p class="bzrv-cs-quiz-rating">${t('cs.quizRatedRecommend', { rating: ratingName(rating) })}</p>
      </div>`;
  }

  /** 卡片内部的动作按钮（揭示 / 下一题 / 对答案）；评级单独摆在卡片下方 */
  private actionHtml(item: ReviewItem): string {
    if (this.isPlainMode()) return '';
    /* 图片遮挡没有统一的「${t('cs.showAnswer')}」：每块自己点开，点完直接评级 */
    if (this.isOcclusionMode()) return '';
    if (this.isQuizMode()) {
      const round = this.quiz;
      if (!round) return '';
      if (round.idx >= round.list.length) {
        return `<button type="button" class="bzrv-btn bzrv-btn--primary" data-act="finish">${t('cs.recordResult')}</button>`;
      }
      if (round.picked === null) {
        const q = round.list[round.idx];
        if (q && q.correctIndices.length > 1) {
          return `<button type="button" class="bzrv-btn bzrv-btn--primary" data-act="quiz-submit"${
            round.pending.length ? '' : ' disabled'
          }>${t('cs.quizSubmit')}</button><span class="bzrv-cs-hint">${t('cs.quizMultiHint')}</span>`;
        }
        return `<span class="bzrv-cs-hint">${t('cs.pressKeys')}</span>`;
      }
      return `<button type="button" class="bzrv-btn bzrv-btn--primary" data-act="next">${
        round.idx + 1 >= round.list.length ? t('cs.seeResult') : t('cs.nextQuestion')
      }${t('cs.enterHint')}</button>`;
    }
    if (this.isClozeMode()) {
      if (!this.clozeReady(item.card!)) return '';
      /* 遮掩形态没有「交卷」，给一颗「全部揭开」；全揭开后按钮消失 */
      if (this.isVeilCloze()) {
        if (this.veilAllShown(item.card!)) return '';
        return `<button type="button" class="bzrv-btn bzrv-btn--primary" data-act="veil-all">${t('cs.veilAll')}</button>`;
      }
      return this.clozeState
        ? ''
        : `<button type="button" class="bzrv-btn bzrv-btn--primary" data-act="check">${t('cs.check')}</button>`;
    }
    if (this.isContextMode()) {
      return this.revealed
        ? ''
        : `<button type="button" class="bzrv-btn bzrv-btn--primary" data-act="reveal">${t('cs.reveal')}</button>`;
    }
    return this.revealed
      ? ''
      : `<button type="button" class="bzrv-btn bzrv-btn--primary" data-act="reveal">${t('cs.showAnswer')}</button>`;
  }

  /**
   * 评级前的提示语：不同方式「先做什么再评」不一样（体检 P11）。
   * 原来一律取「看完答案再评」，做题卡/挖空卡上语义对不上。
   */
  private footHintHtml(): string {
    if (this.isOcclusionMode()) return t('cs.occlRateAfterAll');
    if (this.isQuizMode()) return t('cs.hintRateQuiz');
    if (this.isClozeMode()) return t('cs.hintRateCloze');
    return t('cs.hintRate');
  }

  /** 看完答案才给评级：全文卡没有揭示动作，直接可评；降级看原文也一样 */
  private showRating(item: ReviewItem): boolean {
    if (this.isPlainMode()) return true;
    /* 图片遮挡：所有色块都点掉才给评级；图或区域缺失时按降级看原文处理，不能把卡锁死 */
    if (this.isOcclusionMode()) {
      const occl = item.card?.occlusion;
      if (!occl?.image || !occl.regions?.length || !this.vaultUrl(occl.image)) return true;
      return occl.regions.every((_, i) => this.occlusionRevealed.has(i));
    }
    if (this.isQuizMode()) {
      const round = this.quiz;
      return !!round && round.idx >= round.list.length;
    }
    if (this.isClozeMode()) {
      if (!this.clozeReady(item.card!)) return false;
      /* 遮掩：揭开任意一处就允许评级——看没看全由用户自己定 */
      if (this.isVeilCloze()) return this.veilRevealed.size > 0;
      return !!this.clozeState;
    }
    return this.revealed;
  }

  private ratingHtml(): string {
    return `<div class="bzrv-cs-rate">${ratingsWith((getSettings()).reviewRatingKeys).map(
      (r) => `<button type="button" class="bzrv-btn" data-r="${r.value}">${r.label}<span class="bzrv-cs-rate-key">（${r.key}）</span></button>`,
    ).join('')}</div>`;
  }

  private bind(host: HTMLElement): void {
    /* 退出键：触屏用户进了会话没有物理 Esc，遮罩又被整屏面板盖死——没有这个
       按钮就只能把整轮做完或者杀 App。与 Esc 同一语义（中途退不接下一批）。 */
    host.querySelector('[data-act="exit"]')?.addEventListener('click', () => {
      this.destroy();
      this.opts.onExit(false);
    });
    host.querySelector('[data-act="reveal"]')?.addEventListener('click', () => this.reveal());
    host.querySelector('[data-act="check"]')?.addEventListener('click', () => this.submitCloze());
    /* 遮掩：点灰块揭开那一处；「全部揭开」一次掀完 */
    host.querySelectorAll<HTMLElement>('[data-veil]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.veil);
        if (!Number.isFinite(i) || i < 0) return;
        this.veilRevealed.add(i);
        this.render();
      });
    });
    host.querySelector('[data-act="veil-all"]')?.addEventListener('click', () => {
      const card = this.current()?.card;
      if (card) this.revealAllVeil(card);
    });
    host.querySelector('[data-act="regen"]')?.addEventListener('click', () => void this.regenerate());
    host.querySelector('[data-act="next"]')?.addEventListener('click', () => this.nextQuestion());
    host.querySelector('[data-act="finish"]')?.addEventListener('click', () => void this.finishQuiz());
    host.querySelectorAll<HTMLElement>('[data-r]').forEach((btn) => {
      btn.addEventListener('click', () => void this.rate(btn.dataset.r as Rating));
    });
    host.querySelectorAll<HTMLElement>('[data-opt]').forEach((btn) => {
      btn.addEventListener('click', () => this.pickOption(Number(btn.dataset.opt)));
    });
    host.querySelector('[data-act="quiz-submit"]')?.addEventListener('click', () => {
      const round = this.quiz;
      if (round) this.submitQuizPick(round.pending);
    });
    /* 图片遮挡：点色块只做一件事——让它消失、露出原图；最后一次点击后难度选择才出现 */
    host.querySelectorAll<HTMLElement>('[data-region]').forEach((btn) => {
      const open = (): void => {
        const i = Number(btn.dataset.region);
        if (!Number.isFinite(i) || i < 0 || this.occlusionRevealed.has(i)) return;
        const key = this.current()?.filePath;
        btn.addClass('is-opening');
        window.setTimeout(() => {
          if (this.destroyed || this.current()?.filePath !== key) return;
          this.occlusionRevealed.add(i);
          this.render();
        }, 160);
      };
      btn.addEventListener('click', open);
      btn.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        open();
      });
    });
    /* 顶部类型 tab / 右侧队列：按类型实时跳卡，跳过已评级或未评级的都允许 */
    host.querySelectorAll<HTMLElement>('[data-jump-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = this.opts.queue.findIndex((it) => modeOfItem(it) === btn.dataset.jumpMode);
        if (target >= 0) this.jumpTo(target);
      });
    });
    host.querySelectorAll<HTMLElement>('[data-jump-index]').forEach((btn) => {
      btn.addEventListener('click', () => this.jumpTo(Number(btn.dataset.jumpIndex)));
    });
    /* 听卡片：判定与文案见文件头的纯函数，这里只接线。 */
    host.querySelector('[data-act="speak"]')?.addEventListener('click', () => this.speak());
  }

  // ==================== 听卡片 ====================

  private speakHtml(): string {
    /* 朗读听卡 2026-11-20 暂不展示：入口撤掉，speak()/ttsConfig()/纯函数与接线
       全部保留（用户觉得实现有问题，后续再放回来，届时这里改回一行即可）。 */
    return '';
  }

  /** 「听这张」单独一行：复习区只留回忆本身，改卡去卡片管理器。
      回到原文入口 2026-12-02 按用户要求全部撤掉（出处数据原样保留）。 */
  private footActionsHtml(): string {
    const speak = this.speakHtml();
    return speak ? `<div class="bzrv-cs-foot-actions">${speak}</div>` : '';
  }

  private speakState(): SpeakState {
    if (this.player.isLoading()) return 'loading';
    if (this.player.isPlaying()) return 'playing';
    return 'idle';
  }

  /** 播放态只改这一个按钮的文字，不整页重画——整段 render 会闪 */
  private paintSpeak(host: HTMLElement): void {
    const btn = host.querySelector<HTMLElement>('[data-act="speak"]');
    if (btn) btn.textContent = speakLabelOf(this.speakState());
  }

  /** 朗读配置跟 AI 内容生成走同一个设置源 getSettings，不另造全局单例 */
  private ttsConfig(): TtsConfig {
    const s = getSettings();
    return {
      url: String(s.ttsUrl ?? '').trim(),
      model: String(s.ttsModel ?? '').trim(),
      voice: String(s.ttsVoice ?? '').trim(),
      format: s.ttsFormat === 'wav' ? 'wav' : 'mp3',
      apiKey: String(s.ttsApiKey ?? '').trim(),
    };
  }

  private speak(): void {
    const item = this.current();
    const card = item?.card;
    if (!card) return;
    const { text, truncated } = speakTextOf(card);
    if (!text) {
      this.notice = t('cs.ttsEmpty');
      this.render();
      return;
    }
    const host = this.opts.host;
    const key = card.key || item.filePath;
    if (truncated) this.notice = t('cs.ttsTruncated', { n: SPEAK_CHAR_LIMIT });
    void this.player.toggle(key, text, this.ttsConfig()).then(
      () => this.paintSpeak(host),
      (e: unknown) => {
        this.paintSpeak(host);
        this.notice = t('cs.ttsFailed', { reason: e instanceof Error ? e.message : String(e) });
        this.render();
      },
    );
    this.render();
  }
}
