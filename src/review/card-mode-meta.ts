/* ============================================================
 * bz · 卡片方式的界面元数据（review/card-mode-meta.ts）
 *
 * 制卡界面（card-flow）、复习工作台（review-flow）两处都要显示同一套名字与
 * 图标，以前名字写在 card-flow 里，工作台要显示就得 import 那个带 obsidian
 * 依赖的模块。这里把纯数据单独放出来，两边共用一份，避免「同一个方式两种叫法」。
 * ============================================================ */
import type { CardMode } from './card-mode';
import { t, type MsgKey } from '../i18n/strings';

/** 方式名与说明的文案 key：模块级常量 CARD_MODE_META 仍是中文基准（测试与结构查询用），
 *  界面上一律走 cardModeMetaList() 现取当前语言。
 *  chip：类型 chips / 图例上的短名。中文的挖空名带「（Cloze）」英文括注，和
 *  「AI 抽认卡」「AI 做题」这些全中文 chip 排在一起中英混排（体检 P23）；短名
 *  只放中文，术语说明留在 hint 里。没有 chip 的方式沿用 label。 */
const MODE_KEYS: Record<CardMode, { label: MsgKey; hint: MsgKey; chip?: MsgKey }> = {
  flashcard: { label: 'mode.flashcard', hint: 'mode.flashcard.hint' },
  quiz: { label: 'mode.quiz', hint: 'mode.quiz.hint' },
  cloze: { label: 'mode.cloze', hint: 'mode.cloze.hint', chip: 'mode.clozeShort' },
  media: { label: 'mode.media', hint: 'mode.media.hint' },
  occlusion: { label: 'mode.occlusion', hint: 'mode.occlusion.hint' },
  context: { label: 'mode.context', hint: 'mode.context.hint' },
  plain: { label: 'mode.plain', hint: 'mode.plain.hint' },
};

export interface CardModeMeta {
  value: CardMode;
  label: string;
  hint: string;
  /** 类型 chips / 图例上的短名（缺省用 label）；只影响「列表里的叫法」，
   *  详情与设置仍用全名 label（体检 P23：挖空卡的中文全名带英文括注） */
  chipLabel?: string;
  /** 工作台徽标用的单字符图标 */
  icon: string;
  /** 工作台色档（对应 CSS 的 [data-tone]） */
  tone: string;
  /**
   * 暂不提供给用户：从「可选入口」里摘掉，但实现与数据结构全部保留。
   * 只影响 CARD_MODE_LABELS（制卡/重新生成的选择框）；CARD_MODE_META 仍是全量，
   * 老卡按原模式照常复习，modeMetaOf / cardModeLabel 仍能查到名字与图标。
   */
  hidden?: boolean;
}

/** 全量元数据（含暂不对外展示的三种）：老卡复习与名字查询都走它。
 *  这是**中文基准**常量；界面渲染请用 cardModeMetaList()。 */
export const CARD_MODE_META: readonly CardModeMeta[] = [
  { value: 'flashcard', label: 'AI 抽认卡', hint: '先给一句不能照抄原文的问句，想不起来再看原文', icon: '◆', tone: 'purple' },
  { value: 'quiz', label: 'AI 做题', hint: '按内容生成四选一，每轮只抽其中一部分', icon: '◇', tone: 'orange' },
  { value: 'cloze', label: '挖空卡（Cloze）', chipLabel: '挖空卡', hint: '把关键短语挖掉，自己填回去（社区正名 Cloze，读作「克洛兹」）', icon: '▣', tone: 'blue' },
  { value: 'media', label: '媒体卡', hint: '把图片或音频放进卡里，复习时直接看、直接听', icon: '▧', tone: 'cyan' },
  { value: 'occlusion', label: '图片遮挡', hint: '图片上盖住几处，先回忆再点开对照（Anki 的 Image Occlusion）', icon: '▦', tone: 'pink' },
  { value: 'context', label: '上下文', hint: '只给前后几句，回忆被藏起来的那段', icon: '▤', tone: 'green', hidden: true },
  { value: 'plain', label: '展开全文', hint: '不调用 AI，直接摆出原文，自己评难度', icon: '▬', tone: 'gray', hidden: true },
];

/** 当前语言的全量元数据（图标 / 色调 / hidden 与基准一致，只换文案） */
export function cardModeMetaList(): CardModeMeta[] {
  return CARD_MODE_META.map((m) => {
    const keys = MODE_KEYS[m.value];
    return {
      ...m,
      label: t(keys.label),
      hint: t(keys.hint),
      ...(keys.chip ? { chipLabel: t(keys.chip) } : {}),
    };
  });
}

/**
 * 制卡界面/设置里可选的入口：过滤掉 hidden 的方式。
 * 2026-11-20 挖空（Cloze）解锁——社区正名、Anki 通用写法，归到「导入」组介绍；
 * 上下文 / 展开全文仍保持隐藏，代码与老卡行为全部保留。
 */
export const CARD_MODE_LABELS: ReadonlyArray<{ value: CardMode; label: string; hint: string }> =
  CARD_MODE_META.filter((m) => !m.hidden).map(({ value, label, hint }) => ({ value, label, hint }));

/** 当前语言的可选入口（制卡 / 重新生成的选择框） */
export function cardModeLabels(): ReadonlyArray<{ value: CardMode; label: string; hint: string }> {
  return cardModeMetaList()
    .filter((m) => !m.hidden)
    .map(({ value, label, hint }) => ({ value, label, hint }));
}

/** 一句人话的名字：设置页、提示、工作台徽标都用它 */
export function cardModeLabel(mode: CardMode): string {
  const meta = cardModeMetaList().find((m) => m.value === mode);
  return meta ? meta.label : mode;
}

/** 工作台徽标整套元数据；没写 mode 的老卡按抽认卡显示 */
export function modeMetaOf(mode: CardMode | null | undefined): CardModeMeta {
  const list = cardModeMetaList();
  return list.find((m) => m.value === mode) ?? list[0];
}
