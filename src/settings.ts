/**
 * 设置模型（src/settings.ts）
 *
 * 从 bz 拆出来时只留复习真正会读的字段：复习节奏 / 划线卡 / 做题家 / 提醒 /
 * 记忆拟合 / 面板尺寸，加上 AI、朗读（本地 TTS）与激活码。
 *
 * `core/settings-provider.ts` 的 `panelSizePersist` 会拿 `keyof BzSettings` 做
 * 编译期约束，所以字段名必须与 bz 那份逐字一致——改了会让面板尺寸记忆静默失效。
 */
import { DEFAULT_REVIEW_DIR } from './core/storage-dir';
/* 类型只用于约束上面几个授权事实字段：type-only import，编译后不产生运行时依赖 */
import type { ActivateFailLite, TierReasonLite } from './data/entitlement';
import type { AutoExclusion, AutoFolder, AutoPolicy } from './review/auto/auto-config';

/** 强调色档位：auto 跟随 Obsidian，其余为固定色板。落盘值，body 挂 data-bzaccent 供 CSS 选档。 */
export type AccentMode = 'auto' | 'copper' | 'indigo' | 'moss';

const ACCENT_MODES: AccentMode[] = ['auto', 'copper', 'indigo', 'moss'];

/** 强调色默认档：与 bz Reader 对齐的铜金（2026-11-19 定），新装不再跟着宿主主题色跑 */
export const DEFAULT_ACCENT: AccentMode = 'copper';

/** 非法/历史遗留值一律回落铜金，别把脏档位写到 body 上 */
export function normalizeAccent(v: unknown): AccentMode {
  return ACCENT_MODES.includes(v as AccentMode) ? (v as AccentMode) : DEFAULT_ACCENT;
}

/** 把强调色档位挂到 body，CSS 按 body[data-bzaccent] + .theme-light/.theme-dark 选色。 */
export function applyAccent(v: unknown): void {
  document.body.dataset.bzaccent = normalizeAccent(v);
}

export default interface BzSettings {
  /** 共享 JSON 数据目录（复习的 review.json 住这里） */
  storagePath: string;
  /** 界面语言：auto / zh / en */
  language: string;
  /** 强调色档位（界面交互色单一来源）：auto 跟随 Obsidian，读不到回退铜金 */
  accent: AccentMode;
  /** 高级版激活码（离线验签） */
  licenseKey: string;
  /**
   * 停用名单的本地标记（码 / 版本 / 核对时刻，2026-11-28）。
   *
   * 与 localStorage 双写：只清浏览器存储不该让「已判死」消失。
   * 形状由 data/revoked 解释，这里只负责原样存取。
   */
  revokedMark: unknown;
  /**
   * 这枚码是否已被停用名单判死（2026-11-22）。
   *
   * 不参与任何本地判定（真相在 data/revoked 的本地标记里，每次启动重算），
   * 只做一件事：让**外部工具**（bz 主插件的探针）能读到真实授权状态。
   * 没有它，被封的设备在看板上仍然是「高级版」，封码有没有生效就只能靠猜。
   */
  licenseRevoked?: boolean;
  /**
   * 这枚码被判死的时刻（毫秒，2026-11-22）。
   *
   * 与 `licenseRevoked` 一起给 bz 的探针用：光知道「被封了」看不出封了几天、
   * 还剩几台没掉下来，有时刻才排得出「封了之后多久才真停」。
   */
  licenseRevokedAt?: number;
  /**
   * 当前档位的成因（2026-11-22）：没买 / 到期 / 被封 / 码坏了。
   *
   * 四者都是「基础版」，但该做的事完全不同——引导购买、续费提醒、查误封、
   * 修粘贴。分不清就只能一律当「没买」处理，那是错的。
   */
  licenseTierReason?: TierReasonLite;
  /**
   * 上次激活失败的原因（2026-11-22）。
   *
   * 激活过程只有本插件看得见，bz 那边无从得知。**只记分类，绝不记码原文**。
   * 激活成功一次就清掉。
   */
  licenseActivateFail?: ActivateFailLite;
  /** 上次激活失败的时刻（毫秒） */
  licenseActivateFailAt?: number;
  /**
   * 可信时间的高水位（毫秒，2026-11-28）。
   *
   * 与 localStorage 里那份互为备份：判断激活码到期时用
   * `max(系统时间, 高水位)`，把系统时钟往回拨不会让过期码复活。
   * localStorage 被清掉时从这份恢复；两处都清 = 回到没记录的状态，
   * 但重新激活要求联网，那一步会用服务器时间把锚点顶正。
   */
  licenseSeenAt?: number;

  /** 公告「已经给到哪一条」（本设备）；按 id 只弹一次，空串 = 没记过 */
  announcementSeenId?: string;

  // ===== 复习 =====
  /** 有笔记到期待复习时自动提醒 */
  enableAutoNotify: boolean;
  /** 复习时强制做题（做题家） */
  forceQuizForReview: boolean;
  /** 每日复习上限，0 = 不限 */
  reviewDailyLimit: number;
  /** 间隔缩放（1 = 标准） */
  reviewIntervalScale: number;
  /** Anki 式复习间隔抖动（>=2.5 天的间隔上下浮动，摊平复习高峰；默认开） */
  reviewFuzz: boolean;
  /** Anki 式学习步骤（当天内的短步骤，如 "1m 10m"；空 = 关闭，新卡首次评级直接进 FSRS） */
  reviewLearningSteps: string;
  /** 走完学习步骤后的毕业间隔（天，Anki 默认 1）；Easy 直接毕业走 FSRS 首间隔 */
  reviewGraduatingInterval: number;
  /** Anki 式重新学习步骤：FSRS 阶段点"忘了"后的当天重学（默认 1m 10m；空 = 关闭） */
  reviewRelearnSteps: string;
  /** 文件树显示复习角标 */
  reviewTreeBadge: boolean;
  /** 按复习历史拟合个人记忆曲线 */
  reviewEnableFit: boolean;
  /** 每复习多少次重算一次拟合 */
  reviewFitEveryN: number;
  /** FSRS 目标留存率（desired retention，默认 0.9）：决定排期间隔与提前复习判定 */
  reviewRThreshold: number;
  /**
   * 旧版的**全局**划线卡复习方式（AI 抽认卡 / 填空 / 上下文 / 做题 / 展开全文）。
   *
   * 2026-11-15 起复习方式跟着每张卡自己走（`ReviewCard.mode`），这个字段只做两件事：
   *   1. 老卡片（没有 `mode`）的回落值；
   *   2. 加入计划时的默认值（`reviewCardDefaultMethod` 为「手动」时不再读它）。
   * 新代码不要直接读它，用 `card-ai.ts` 的 `modeOfCard()`；设置页也不再暴露这个开关。
   */
  reviewCardMode: 'flashcard' | 'cloze' | 'context' | 'quiz' | 'plain' | 'media' | 'occlusion';
  /**
   * 新卡默认制卡方式：manual = 每次让用户选（默认）；
   * 选了具体方式就不再弹选择界面，新卡一律按它制。
   */
  reviewCardDefaultMethod: 'manual' | 'flashcard' | 'cloze' | 'context' | 'quiz' | 'plain' | 'media' | 'occlusion';
  /** 评级键位（四个字符，顺序＝忘了/困难/一般/简单；默认 1234） */
  reviewRatingKeys: string;
  /** 同一组兄弟卡（反向卡/挖空拆卡）一轮只出一张，避免连着复习同一段内容；默认开 */
  reviewBurySiblings: boolean;
  /** 休假到哪天（ISO；空 = 不休假）。到期那天把整份计划顺延，回来不雪崩 */
  reviewVacationUntil: string;
  /** 休假开始时间（ISO；用于算顺延多长，用户看不到） */
  reviewVacationFrom: string;
  /** 最长复习间隔（天；0 = 不限） */
  reviewMaxIntervalDays: number;
  /** 手填 FSRS-7 权重（34 个数，逗号分隔；空 = 用拟合值） */
  reviewFsrsWeights: string;
  /** 每轮新条目上限（0 = 不限） */
  reviewNewLimit: number;
  /** 每轮到期条目上限（0 = 不限） */
  reviewReviewLimit: number;
  /** 本轮顺序：先清到期（due-first）/ 先上新卡（new-first）；用字符串是为了走通用文本绑定 */
  reviewOrder: string;
  /** 每日提醒时间 HH:MM（空 = 不提醒） */
  reviewRemindAt: string;
  /** 上次提醒的日期（YYYY-MM-DD，防一天弹多次；用户看不到） */
  reviewRemindLast: string;
  /** 低配/纯文字：分析改走文字报告，不跑动效 */
  reviewAnalysisPlain: boolean;
  /** 做题时每轮抽题比例（1/3、1/2…） */
  reviewCardQuizRatio: number;
  /**
   * 挖空卡的复习形态（2026-12-01，全局）。
   *
   * `input` 填空：空位是一排输入框，填完对答案（默认，老行为）；
   * `veil` 遮掩：整句照常显示，空位盖成灰块，点一下揭开、自己对着看。
   *
   * 为什么是全局而不是每张卡：挖空内容本身不变，变的只是「考的时候要不要打字」，
   * 这是一阵子的习惯，不是某张卡的性质；用户明确要求在设置里自由切换。
   */
  reviewClozeStyle: 'input' | 'veil';
  /**
   * 挖空判分是否忽略标点（2026-12-03，用户反馈）。
   *
   * 默认关：标点算答案的一部分，只由标点组成的空（如「；」）也能正常考。
   * 打开后「应收账款」与「应收账款。」都算对；标点-only 的答案仍精确比。
   */
  reviewClozePunctFilter: boolean;
  /**
   * 挖空空位是否按各自答案长度伸缩（2026-12-03，用户反馈）。
   *
   * 默认关：整张卡统一取最长答案的宽度，不暴露每个空有几个字。
   * 打开后填空输入框和遮掩灰块都按各自答案长度给宽度，排版更自然，
   * 但等于把字数提示印在题面上；这是用户明确要的取舍。
   */
  reviewClozeAutoWidth: boolean;
  /**
   * 挖空卡确认题面是否跳过 AI（2026-12-04，用户反馈）。
   *
   * 默认关：进确认页前先让模型挑几个空位，用户再改。
   * 打开后确认页直接给干净原文、一个空都不挖，用户自己拖选；
   * 「重新生成」仍会临时调一次 AI，不受这个开关限制。
   */
  reviewClozeSkipAi: boolean;
  /**
   * 是否取消单个空位的字数上限（2026-12-04，用户反馈）。
   *
   * 默认关：一个空最多 30 字，避免一次挖掉整句、题面失去提示。
   * 打开后拖多长都行（仍保留「挖完至少留 4 个可见字」的底线）。
   */
  reviewClozeNoMaxSpan: boolean;
  /** 被监控并自动加入复习的文件夹（旧字段：保留镜像，运行期以 reviewAutoFolders 为准） */
  reviewWatchedFolders: string[];
  /** 排除在自动加入之外的笔记（旧字段：保留镜像） */
  reviewExcludedNotes: string[];
  /** 自动加入：监控目录（稳定 id + 独立策略 + 本月统计） */
  reviewAutoFolders: AutoFolder[];
  /** 自动加入：全局新笔记处理方式 */
  reviewAutoPolicy: AutoPolicy;
  /** 自动加入：例外记录（挂目录 id；null = 未归类） */
  reviewAutoExcluded: AutoExclusion[];
  /** 自动加入结构版本：0/缺失 = 旧两数组，启动时迁移；2 = 目录对象 + 例外挂目录 */
  reviewAutoVersion: number;
  /** 面板布局（预留） */
  reviewSkin: string;
  /** 面板主题（预留） */
  reviewSkinTheme: string;
  /** 主界面打开方式：native = Obsidian 标签页（默认），popup = 插件自绘浮层 */
  reviewPanelMode: 'native' | 'popup';
  /** 主面板宽高记忆，0 = 未拖过 */
  reviewPanelWidth: number;
  reviewPanelHeight: number;
  /** 做题家每篇笔记出题数量，'0' = 自动 */
  questionsPerNote: string;
  /** 做题家：四选一（关闭则填空） */
  enableMultipleChoice: boolean;
  /** 做题家：每次打乱选项顺序 */
  shuffleQuestions: boolean;
  /** 做题家：出题难度 */
  difficulty: string;

  // ===== AI（划线卡的抽认卡与出题要用）=====
  aiProvider: string;
  /** 18 家注册表里除老三家外的密钥（键 = provider id）；老三家仍用各自旧键 */
  aiApiKeys: Record<string, string>;
  /** 自定义服务商的报文协议：openai / anthropic */
  aiCustomProtocol: string;
  /** 自定义通道的附加请求头（一行一个 `Header: value`；2026-11-22 加） */
  aiCustomHeaders: string;
  deepseekApiKey: string;
  zhipuPlanApiKey: string;
  ollamaApiKey: string;
  aiCustomEndpoint: string;
  aiCustomApiKey: string;
  aiModelOverrides: Record<string, string>;
  aiMaxTokensOverrides: Record<string, number>;
  aiThinkingOverrides: Record<string, string>;
  /**
   * 共享 bz Reader 的 AI 配置（2026-11-19）：自己没配时借用对方填好那份。
   *
   * 默认**开**，且只在真的借到「能发请求」的配置时才生效；借来的配置只活在
   * 内存里，不写回本插件、不改对方文件。关掉即各用各的。
   */
  aiShareReader: boolean;
  /** 第二大脑的本地 Ollama 地址（向量化拉模型列表用） */
  secondBrainOllamaUrl: string;
  /** 第二大脑在移动端的远程 Ollama 地址 */
  secondBrainRemoteOllamaUrl: string;

  // ===== 朗读（听卡片用的本地 TTS）=====
  /** 本地 TTS 服务地址（如 http://127.0.0.1:5000）；留空则不能朗读 */
  ttsUrl: string;
  /** 服务端音色名；留空用服务端默认 */
  ttsVoice: string;
  /** 音频格式 */
  ttsFormat: string;
  /** 服务端模型名；留空用服务端默认 */
  ttsModel: string;
  /** 可选的服务鉴权密钥 */
  ttsApiKey: string;
}

export const DEFAULT_SETTINGS: BzSettings = {
  /* 与 bz 的默认值故意不同：bz 用 CONFIG/STORAGE，这里用库根 bz-review/storage，
     两个插件同时装也不会抢同一个 review.json。 */
  storagePath: DEFAULT_REVIEW_DIR,
  language: 'auto',
  accent: DEFAULT_ACCENT,
  licenseKey: '',
  revokedMark: null,
  announcementSeenId: '',

  enableAutoNotify: true,
  forceQuizForReview: true,
  reviewDailyLimit: 0,
  reviewIntervalScale: 1,
  /* Anki 默认对 >=2.5 天的复习间隔做 fuzz，避免同一天到期的卡扎堆。 */
  reviewFuzz: true,
  /* Anki 默认学习步骤：当天 1m + 10m，走完毕业（1 天）；留空 = 直接 FSRS。 */
  reviewLearningSteps: '1m 10m',
  reviewGraduatingInterval: 1,
  reviewRelearnSteps: '1m 10m',
  reviewTreeBadge: true,
  reviewEnableFit: true,
  reviewFitEveryN: 10,
  reviewRThreshold: 0.9,
  reviewCardMode: 'flashcard',
  /* 默认「手动」：加入计划那一刻每次问用户选哪种制卡方式（用户 2026-11-15 拍板的默认值） */
  reviewCardDefaultMethod: 'manual',
  reviewRatingKeys: '1234',
  reviewBurySiblings: true,
  reviewVacationUntil: '',
  reviewVacationFrom: '',
  reviewMaxIntervalDays: 0,
  reviewFsrsWeights: '',
  reviewNewLimit: 0,
  reviewReviewLimit: 0,
  reviewOrder: 'due-first',
  reviewRemindAt: '',
  reviewRemindLast: '',
  reviewAnalysisPlain: false,
  reviewCardQuizRatio: 3,
  reviewClozeStyle: 'input',
  reviewClozePunctFilter: false,
  reviewClozeAutoWidth: false,
  reviewClozeSkipAi: false,
  reviewClozeNoMaxSpan: false,
  reviewWatchedFolders: [],
  reviewExcludedNotes: [],
  /* 自动加入（2026-12-04 重做）：目录对象化 + 例外挂目录；旧两个数组只做镜像与迁移来源 */
  reviewAutoFolders: [],
  reviewAutoPolicy: 'ask',
  reviewAutoExcluded: [],
  /* 0 = 还没迁移；启动时 migrateAutoSettings 读完旧两数组后写 2。
     千万别默认 2：Object.assign 合并默认值会把旧用户的目录直接盖成空。 */
  reviewAutoVersion: 0,
  reviewSkin: 'default',
  reviewSkinTheme: 'sage',
  /* 默认原生页：Obsidian 用户对标签页的心智比浮层稳，也不挡正在看的笔记 */
  reviewPanelMode: 'native',
  reviewPanelWidth: 0,
  reviewPanelHeight: 0,
  questionsPerNote: '0',
  enableMultipleChoice: true,
  shuffleQuestions: true,
  difficulty: 'medium',

  aiProvider: '',
  aiApiKeys: {},
  aiCustomProtocol: 'openai',
  aiCustomHeaders: '',
  deepseekApiKey: '',
  zhipuPlanApiKey: '',
  ollamaApiKey: '',
  aiCustomEndpoint: '',
  aiCustomApiKey: '',
  aiModelOverrides: {},
  aiMaxTokensOverrides: {},
  aiThinkingOverrides: {},
  /* 默认共享：新手多半只在一边填过 AI，另一边不该让他再抄一遍密钥 */
  aiShareReader: true,
  secondBrainOllamaUrl: '',
  secondBrainRemoteOllamaUrl: '',

  ttsUrl: '',
  ttsVoice: '',
  ttsFormat: 'mp3',
  ttsModel: '',
  ttsApiKey: '',
};
