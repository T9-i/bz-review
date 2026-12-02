/**
 * 统计页分页（2026-12-02）
 *
 * 用户口径：统计页做成 bz Reader 统计页那种横向分页，成就并进统计里当一页。
 * 这里是分页的单一来源——顺序、合法性、默认页、记忆键都在这一处，ui.ts 与
 * stats-ui.ts 只消费不另写。
 *
 * 纯函数、不 import obsidian：脏值一律回「概览」，升级/回滚都不会让页面空着。
 * 存取走调用方的 App#loadLocalStorage / saveLocalStorage（按库隔离，Obsidian
 * 也不建议直接摸 localStorage）。
 */

/** 分页顺序＝界面上的顺序（概览 → 时间 → 记忆 → 内容 → 成就） */
export const STATS_TABS = ['overview', 'time', 'memory', 'content', 'achv'] as const;

export type StatsTab = (typeof STATS_TABS)[number];

/** 记住上次停留的分页（App#loadLocalStorage 的键） */
export const STATS_TAB_STORAGE_KEY = 'bzrvStatsTab';

/** 任意值 → 合法分页；不认识的一律回概览 */
export function statsTabOf(value: unknown): StatsTab {
  const raw = typeof value === 'string' ? value.trim() : '';
  return (STATS_TABS as readonly string[]).includes(raw) ? (raw as StatsTab) : 'overview';
}
