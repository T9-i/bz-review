/**
 * 独立复习界面顶部的页签（2026-12-02 二改）
 *
 * 用户口径：只留「复习 / 管理 / 已完成」三个带图标的页签；创建升成右侧图标、
 * 统计收进「更多」，日期副题整块去掉。
 *   1. 复习 = 主列表，主队列时选中；
 *   2. 管理 / 已完成各是一个内置页，进对应页时那个页签选中；
 *   3. 每个页签带 .bzrv-stutab-ic 图标，与文字一一对应；
 *   4. 嵌入 reader 时整排页签由 CSS 收起、页签由宿主画。
 * 纯函数钉在 render 层。
 */
import { describe, expect, it } from 'vitest';
import { HEAD_TABS, panelHeadHtml, queueViewHtml } from '../src/review/render';

/** 只截页签条那一段：右侧图标列与「更多」菜单里也有 data-act，不能整段数 */
function tabsOf(html: string): string {
  return html.slice(html.indexOf('bzrv-head-tabs'), html.indexOf('bzrv-panel-head-sp'));
}

describe('独立界面头行：三个页签', () => {
  it('页签身份与顺序固定：复习 / 管理 / 已完成，各带一颗图标', () => {
    expect([...HEAD_TABS]).toEqual(['home', 'manager', 'arch']);
    const tabs = tabsOf(panelHeadHtml());
    const order = [...tabs.matchAll(/data-act="(home|manager|arch)"/g)].map((m) => m[1]);
    expect(order).toEqual(['home', 'manager', 'arch']);
    for (const text of ['复习', '管理', '已完成']) {
      expect(tabs).toContain(text);
    }
    /* 创建 / 统计已经不在页签里：创建在右侧图标列，统计在「更多」菜单 */
    expect(tabs).not.toContain('创建');
    expect(tabs).not.toContain('统计');
    expect((tabs.match(/bzrv-stutab-ic/g) ?? []).length).toBe(HEAD_TABS.length);
  });

  it('主队列时只有「复习」选中', () => {
    const on = [...tabsOf(panelHeadHtml()).matchAll(/class="bzrv-stutab is-on" data-act="(\w+)"/g)].map((m) => m[1]);
    expect(on).toEqual(['home']);
  });

  it('进统计页时页签全灭（统计已收进「更多」，不再占页签）', () => {
    const html = panelHeadHtml({ activePage: 'stats' });
    expect(html).not.toMatch(/class="bzrv-stutab is-on"/);
  });

  it('已完成与管理的页签各自对应自己的页', () => {
    expect(panelHeadHtml({ activePage: 'arch' })).toMatch(/class="bzrv-stutab is-on" data-act="arch"/);
    expect(panelHeadHtml({ activePage: 'manager' })).toMatch(/class="bzrv-stutab is-on" data-act="manager"/);
  });

  it('主队列头行也带这排页签（queueViewHtml 走同一个 panelHeadHtml）', () => {
    const html = queueViewHtml([], { now: new Date(2026, 11, 2).getTime() });
    expect(html).toContain('bzrv-head-tabs');
    /* 日期副题整块撤掉，头行不再有 sub 段 */
    expect(html).not.toContain('bzrv-panel-head-sub');
    /* 统计入口仍在，但住在「更多」菜单里 */
    expect(html).toContain('data-act="stats"');
    expect(tabsOf(html)).not.toContain('data-act="stats"');
    expect(html).toMatch(/data-act="home"/);
  });
});
