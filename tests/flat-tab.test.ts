/**
 * 独立复习界面顶部的页签（2026-12-02 改版）
 *
 * 用户口径：从左到右「复习 / 创建 / 管理 / 已完成 / 统计」。
 *   1. 复习 = 主列表，主队列时选中；
 *   2. 创建 = 打开制卡面板的动作，不占「当前页」高亮；
 *   3. 管理 / 已完成 / 统计各是一个内置页，进对应页时那个页签选中；
 *   4. 嵌入 reader 时整排页签由 CSS 收起、页签由宿主画。
 * 纯函数钉在 render 层。
 */
import { describe, expect, it } from 'vitest';
import { HEAD_TABS, panelHeadHtml, queueViewHtml } from '../src/review/render';

describe('独立界面头行：五个页签', () => {
  it('页签身份与顺序固定：复习 / 创建 / 管理 / 已完成 / 统计', () => {
    expect([...HEAD_TABS]).toEqual(['home', 'create', 'manager', 'arch', 'stats']);
    const html = panelHeadHtml();
    /* 只看页签条那一段：更多菜单里也有一个「创建」入口 */
    const tabs = html.slice(html.indexOf('bzrv-head-tabs'), html.indexOf('bzrv-panel-head-pipe'));
    const order = [...tabs.matchAll(/data-act="(home|create|manager|arch|stats)"/g)].map((m) => m[1]);
    expect(order).toEqual(['home', 'create', 'manager', 'arch', 'stats']);
    for (const text of ['复习', '创建', '管理', '已完成', '统计']) {
      expect(html).toContain(text);
    }
  });

  it('主队列时只有「复习」选中', () => {
    const html = panelHeadHtml();
    const on = [...html.matchAll(/class="bzrv-stutab is-on" data-act="(\w+)"/g)].map((m) => m[1]);
    expect(on).toEqual(['home']);
  });

  it('进统计页时「统计」选中、复习淡化，创建永远不高亮', () => {
    const html = panelHeadHtml({ activePage: 'stats' });
    expect(html).toMatch(/class="bzrv-stutab is-on" data-act="stats"/);
    expect(html).not.toMatch(/class="bzrv-stutab is-on" data-act="home"/);
    /* 创建是动作：任何页签态下它都不带 is-on */
    expect(html).not.toMatch(/class="bzrv-stutab is-on" data-act="create"/);
  });

  it('已完成与管理的页签各自对应自己的页', () => {
    expect(panelHeadHtml({ activePage: 'arch' })).toMatch(/class="bzrv-stutab is-on" data-act="arch"/);
    expect(panelHeadHtml({ activePage: 'manager' })).toMatch(/class="bzrv-stutab is-on" data-act="manager"/);
  });

  it('主队列头行也带这排页签（queueViewHtml 走同一个 panelHeadHtml）', () => {
    const html = queueViewHtml([], { now: new Date(2026, 11, 2).getTime() });
    expect(html).toContain('bzrv-head-tabs');
    expect(html).toContain('data-act="stats"');
    expect(html).toMatch(/data-act="home"/);
  });
});
