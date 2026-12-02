/**
 * bz-reader 嵌入门面的纯契约（2026-11-19 起，2026-12-02 二改「更多」菜单形态）。
 *
 * 嵌入时 Review 面板的品牌/标题头行让位给 bz-reader 自己的「复习」页签，入口图标
 * 改渲染进宿主的动作栏。按钮 HTML 与高亮口径必须和面板内那套一致，否则同一个功能
 * 会在两个位置长出两套文案、两套高亮规则。
 *
 * 2026-12-02 二改：头行四颗（create/filter/more/settings），创建升成图标、统计收进
 * 菜单；菜单只留顶栏没有的入口（batch/trash/stats/books/close），创建 / 筛选 / 设置
 * 保留为 is-head-dup 的窄屏副本。悬停提示由 ui.bindPanelHead 用 setTooltip 挂载后补，
 * 所以纯 HTML 里仍然不出现 aria-label / title。
 */
import { describe, expect, it } from 'vitest';
import {
  PANEL_HEAD_ACTS, MORE_MENU_ACTS, panelActIsOn, panelHeadBtnsHtml, panelMoreMenuHtml, queueViewHtml,
} from '../src/review/render';

/** 从生成的 HTML 里挑按钮身份（保留模板顺序，顺序漂移也算漂移） */
function actsOf(html: string): string[] {
  return [...html.matchAll(/data-act="([^"]+)"/g)].map((m) => m[1]);
}

/** 从生成的 HTML 里挑出带 is-on 的那几颗（头行图标是 data-act 在前、菜单项是 class 在前，故按 button 块整体取） */
function onActsOf(html: string): string[] {
  return [...html.matchAll(/<button\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => /\bis-on\b/.test(tag))
    .map((tag) => tag.match(/data-act="([^"]+)"/)?.[1])
    .filter((a): a is string => !!a);
}

describe('嵌入动作栏 · 头行图标 HTML', () => {
  it('头行 4 颗身份固定，顺序不漂移', () => {
    expect([...PANEL_HEAD_ACTS]).toEqual(['create', 'filter', 'more', 'settings']);
  });

  it('头行按钮 + 菜单项合起来覆盖全部入口，顺序固定', () => {
    expect(actsOf(panelHeadBtnsHtml())).toEqual([
      'create', 'filter', 'more',
      'create', 'batch', 'trash', 'stats', 'books', 'filter', 'settings', 'close',
      'settings',
    ]);
    expect([...MORE_MENU_ACTS]).toEqual(['create', 'batch', 'trash', 'stats', 'books', 'filter', 'settings', 'close']);
  });

  it('批量选择与关闭只留在更多菜单，底栏不再画这些入口', () => {
    const menu = panelMoreMenuHtml();
    for (const act of ['batch', 'trash', 'stats', 'books', 'close']) {
      expect(menu, act).toContain(`data-act="${act}"`);
    }
    expect(menu).toContain('批量选择');
    expect(menu).toContain('关闭');
    const html = queueViewHtml([], {});
    const footer = html.slice(html.indexOf('bzrv-q-footer'));
    expect(footer).not.toContain('data-act="batch"');
    expect(footer).not.toContain('data-act="create"');
  });

  it('头行图标有 sr-only 可读名，菜单项用真实文本，HTML 不挂悬停气泡属性', () => {
    const html = panelHeadBtnsHtml();
    /* 头行 4 颗各有 sr-only；菜单项靠真实标题文本而非 sr-only */
    expect((html.match(/bzrv-sr-only/g) ?? []).length).toBe(PANEL_HEAD_ACTS.length);
    expect((html.match(/data-lucide=/g) ?? []).length).toBe(PANEL_HEAD_ACTS.length + MORE_MENU_ACTS.length);
    /* 提示在挂载后由 setTooltip 补，markup 里仍不写这些属性 */
    expect(html).not.toMatch(/aria-label|setTooltip|\btitle\s*=/);
  });

  it('菜单默认隐藏，只列顶栏没有的入口，创建/筛选/设置是窄屏副本', () => {
    const menu = panelMoreMenuHtml();
    expect(menu).toContain('class="bzrv-more-menu" hidden');
    for (const text of ['创建', '批量选择', '已移出', '统计', '按书档案', '筛选', '设置', '关闭']) {
      expect(menu).toContain(text);
    }
    /* 副标题已撤，菜单更紧凑 */
    expect(menu).not.toContain('文字 / 媒体 / 图片遮挡');
    /* 全菜单只在关闭前留一条横线 */
    expect((menu.match(/bzrv-more-sep/g) ?? []).length).toBe(1);
    /* 顶栏已有的三项带副本标记，桌面由 CSS 收起 */
    for (const act of ['create', 'filter', 'settings']) {
      expect(menu).toMatch(new RegExp(`class="bzrv-more-item is-head-dup" data-act="${act}"`));
    }
    expect(menu).not.toMatch(/is-head-dup[^"]*" data-act="batch"/);
    expect(menu).not.toContain('卡片管理器');
  });

  it('传入 activePage 时 HTML 自带高亮，和纯函数口径一致', () => {
    const expectedByPage: Record<string, string[]> = {
      arch: [],
      manager: [],
      trash: ['trash'],
      stats: ['stats'],
      books: ['books'],
      settings: ['settings', 'settings'],
    };
    expect(onActsOf(panelHeadBtnsHtml())).toEqual([]);
    for (const [page, expected] of Object.entries(expectedByPage)) {
      expect(onActsOf(panelHeadBtnsHtml(page)), page).toEqual(expected);
    }
  });
});

describe('嵌入动作栏 · 高亮计算', () => {
  it('trash / books / settings 各自只落在对应入口，filter/more/close 从不参与', () => {
    expect(panelActIsOn('filter', 'trash')).toBe(false);
    expect(panelActIsOn('more', 'trash')).toBe(false);
    expect(panelActIsOn('close', 'trash')).toBe(false);
    expect(panelActIsOn('trash', 'trash')).toBe(true);
    expect(panelActIsOn('books', 'books')).toBe(true);
    expect(panelActIsOn('settings', 'settings')).toBe(true);
  });

  it('统计收进菜单后仍会亮，已完成 / 管理 / 创建没有头行入口可亮', () => {
    expect(panelActIsOn('stats', 'stats')).toBe(true);
    for (const page of [null, undefined, 'achv', 'arch', 'manager']) {
      expect([...PANEL_HEAD_ACTS, ...MORE_MENU_ACTS].filter((a) => panelActIsOn(a, page))).toEqual([]);
    }
  });
});
