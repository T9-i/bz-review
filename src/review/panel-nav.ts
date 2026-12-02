/**
 * 头栏页签语义（2026-12-02 改版）
 *
 * 用户口径：顶部页签从左到右「复习、创建、管理、已完成、统计」。
 *   · 复习 = 回主列表（home）；
 *   · 创建 = 打开制卡面板，不切页（action，不算页面）；
 *   · 管理 / 已完成 / 统计 = 各自的内置页，点哪个进哪个、幂等。
 *
 * 统计的内部分页（概览 / 时间 / 记忆 / 内容 / 成就）见 stats-tabs.ts，
 * 不在这份「页」的路由里。
 *
 * 纯函数、无 obsidian 运行期依赖，单测直接跑。
 */

/** 头栏能点的页面；home = 顶部「复习」页签（回主列表）。与 ui.page 的类型对齐。 */
export type PanelPage = 'home' | 'settings' | 'stats' | 'arch' | 'books' | 'manager' | 'trash';

/** 点页签后的目标页：除 home 回主列表外，都是某个内置页 */
export type PanelTarget = Exclude<PanelPage, 'home'> | null;

/**
 * 页签点击后的目标页。
 *
 * `current` 只作语义留档（点同页也停在该页、不 toggle），不参与分支——保留它是
 * 为了让调用方一眼看清「从哪一页点过来」，以及将来若要恢复 toggle 有迹可循。
 */
export function nextPanelPage(_current: string | null | undefined, clicked: PanelPage): PanelTarget {
  return clicked === 'home' ? null : clicked;
}

/** 点搜索图标后的固定状态：回主列表 + 展开搜索面板 */
export const FILTER_CLICK_STATE = { page: null, filterOpen: true } as const;
