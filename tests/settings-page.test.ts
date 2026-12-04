// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { aboutBarHtml, foldHeadHtml, GROUP_IDS, GROUP_ORDER, groupSummary, orderGroups, pluginGroupHtml, settingsAnchorScrollTop } from '../src/review/ui/settings-page-pure';

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

describe('复习设置页 · 折叠骨架与关于条', () => {
  it('关于条五个出口齐全（GitHub / 视频 / 群 / 支持作者 / 更新日志）', () => {
    const html = aboutBarHtml('1.0.0', false, '');
    for (const act of ['aboutgithub', 'aboutvideo', 'copygroup', 'support', 'changelog']) {
      expect(html).toContain(`data-act="${act}"`);
    }
  });

  it('关于条带品牌、版本号与身份徽章（品牌头，与 reader 同款）', () => {
    const html = aboutBarHtml('1.0.0', false, '');
    expect(html).toContain('bzs-about-logo');
    expect(html).toContain('>bz Review<');
    expect(html).toContain('v1.0.0');
    expect(html).toContain('基础版');
    expect(html).not.toContain('tagline');
  });

  it('关于条不挂悬停气泡属性（仓库禁令）', () => {
    const html = aboutBarHtml('1.0.0', true, '面包');
    expect(html).not.toContain('title=');
    expect(html).not.toContain('aria-label=');
    expect(html).toContain('bzs-sr-only');
  });

  it('每个分组都有折叠 id（落点 bz-set-<id>）', () => {
    for (const name of GROUP_ORDER) expect(GROUP_IDS[name]).toBeTruthy();
    expect(new Set(Object.values(GROUP_IDS)).size).toBe(Object.keys(GROUP_IDS).length);
  });

  it('折叠组头：图标位 / 组名 / 摘要 / 项数 / 箭头，键盘可达', () => {
    const html = foldHeadHtml({ id: 'data', title: '数据', summary: 'bz-review/storage', count: 3, open: false });
    expect(html).toContain('data-act="setfold"');
    expect(html).toContain('data-k="data"');
    expect(html).toContain('role="button"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('bzs-foldico');
    expect(html).toContain('bz-review/storage');
    expect(html).toContain('>3<');
    expect(html).toContain('bzs-foldchev');
  });

  it('项数传负数：组头不渲染数字（专用整块自己报数）', () => {
    const html = foldHeadHtml({ id: 'auto', title: '自动加入', summary: '2 个文件夹 · 先问我', count: -1, open: true });
    expect(html).not.toContain('bzs-foldnum');
    expect(html).toContain('2 个文件夹 · 先问我');
  });

  it('展开状态进 aria-expanded，收起时摘要仍在', () => {
    const html = foldHeadHtml({ id: 'ui', title: '界面', summary: '铜金 · 面板', count: 4, open: true });
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('铜金 · 面板');
  });

  it('组摘要读当前值：开关 / 每日上限 / 文件夹数 / AI 服务商', () => {
    expect(groupSummary('检查提醒', { enableAutoNotify: false })).toBe('关');
    expect(groupSummary('检查提醒', { enableAutoNotify: true })).toBe('开');
    expect(groupSummary('复习节奏', { reviewDailyLimit: 30 })).toContain('30');
    expect(groupSummary('复习节奏', { reviewDailyLimit: 0 })).toBe('不限');
    /* 旧字段仍可读：迁移后按目录数 + 默认策略出摘要 */
    expect(groupSummary('自动加入', { reviewWatchedFolders: ['a', 'b'] })).toContain('2');
    expect(groupSummary('自动加入', {})).toBe('还没设置');
    expect(groupSummary('AI', { aiProvider: 'deepseek' })).toBe('deepseek');
    expect(groupSummary('AI', {})).toBe('未配置');
  });

  it('阅读顺序：自动加入紧跟数据，导入沉到最后', () => {
    expect(GROUP_ORDER.indexOf('自动加入')).toBeLessThan(GROUP_ORDER.indexOf('检查提醒'));
    expect(GROUP_ORDER.indexOf('检查提醒')).toBeLessThan(GROUP_ORDER.indexOf('划线卡'));
    expect(GROUP_ORDER[GROUP_ORDER.length - 1]).toBe('导入');
  });

  it('orderGroups 按阅读顺序排，未知组追加末尾且不改入参', () => {
    const input = [{ name: '导入' }, { name: '新组' }, { name: '数据' }];
    const out = orderGroups(input);
    expect(out.map((g) => g.name)).toEqual(['数据', '导入', '新组']);
    expect(input.map((g) => g.name)).toEqual(['导入', '新组', '数据']);
  });

  it('折叠状态记在模块级，重绘不丢（用户采纳的增强）', () => {
    const page = read('src/review/ui/settings-page.ts');
    expect(page).toContain('const FOLD_OPEN = new Set<string>()');
    expect(page).toContain('FOLD_OPEN.add(id)');
    expect(page).toContain('FOLD_OPEN.delete(id)');
  });

  it('设置页入口接上新渲染器，五个出口接上真功能', () => {
    const ui = read('src/review/ui.ts');
    expect(ui).toContain('renderReviewSettingsPage');
    const page = read('src/review/ui/settings-page.ts');
    expect(page).toContain('openReviewChangelog');
    expect(page).toContain('openReviewSupportDialog');
    expect(page).toContain('copyReviewGroupId');
  });

  it('插件组三态：未装安装、装了没启用启用、已启用打开', () => {
    /* 2026-11-21 用户要求：Reader 没安装或没启用时，空态点入口要能把人送到这里 */
    const off = pluginGroupHtml({ installed: false, enabled: false, broken: false, version: '' });
    expect(off).toContain('data-act="readerinstall"');
    expect(off).toContain('data-group="插件"');
    expect(off).toContain('未安装');
    const disabled = pluginGroupHtml({ installed: true, enabled: false, broken: false, version: '1.0.0' });
    expect(disabled).toContain('data-act="readerenable"');
    expect(disabled).toContain('（未启用）');
    expect(disabled).toContain('未启用');
    const on = pluginGroupHtml({ installed: true, enabled: true, broken: false, version: '1.0.0' });
    expect(on).toContain('data-act="readeropen"');
    expect(on).toContain('已安装');
  });

  it('授权组有高级功能对照弹窗入口（免费版行，与 reader 同款）', () => {
    const schema = read('src/review/settings-schema.ts');
    /* 文案走语言包：源码断言 key，中文原文在 src/i18n/zh.ts。 */
    expect(schema).toContain("name: t('settings.lic.paid')");
    expect(schema).toContain('openReviewUnlockDialog');
    const build = read('scripts/build-css.mjs');
    expect(build).toContain('unlock.css');
  });

  it('数据目录行是 Reader 同款选择钮，不是 chips / 手输框', () => {
    const schema = read('src/review/settings-schema.ts');
    const at = schema.indexOf("name: t('settings.data.dir')");
    const dataRow = schema.slice(Math.max(0, at - 120), at + 1800);
    expect(dataRow).toContain("type: 'custom'");
    expect(dataRow).toContain('bzs-pickdir');
    expect(dataRow).toContain('pickFolderNative');
    expect(dataRow).not.toContain("type: 'path'");
    expect(schema).toContain('getSettings().storagePath = next');
    expect(schema).toContain('await saveSettings()');
    const css = read('src/review/ui/styles/settings-page.css');
    expect(css).toContain('.bzs-pickdir-path');
  });

  it('自动加入组走专用整块，不再借用通用 path/list 行', () => {
    const schema = read('src/review/settings-schema.ts');
    const auto = read('src/review/auto/auto-ui.ts');
    const at = schema.indexOf("name: '自动加入'");
    expect(at).toBeGreaterThan(-1);
    const group = schema.slice(at, at + 700);
    expect(group).toContain("type: 'custom'");
    expect(group).toContain('renderAutoBlock');
    expect(group).not.toContain("type: 'path'");
    expect(group).not.toContain("type: 'list'");
    expect(auto).toContain('bzrv-auto-segs');
    expect(auto).toContain('bzrv-auto-fbody');
  });

  it('折叠组体用 0fr→1fr 过渡，组间只隔 8px（与 reader 同款）', () => {
    const css = read('src/review/ui/styles/settings-page.css');
    expect(css).toContain('.bzs-set-folds');
    expect(css).toContain('grid-template-rows: 0fr');
    expect(css).toContain('.bzs-setgrp.is-open .bzs-foldbody');
    expect(css).toContain('gap: 8px');
    /* 旧两列的编号与英文副标不再回来 */
    expect(css).not.toContain('counter(bzsp-grp');
    expect(css).not.toContain('data-en');
  });

  it('合计满 50 条弹同一份对照窗，只引导购买，激活码统一在授权组填', () => {
    /* 2026-11-21 统一入口：额度到顶的识别从 app.ts 搬到 add-flow.ts */
    const flow = read('src/review/add-flow.ts');
    expect(flow).toContain('QuotaExceededError');
    expect(flow).toContain('openQuotaUpgradeDialog');
    expect(flow).not.toContain("msg.includes('基础版最多')");
    const dlg = read('src/review/ui/unlock-dialog.ts');
    expect(dlg).not.toContain('unlockactivate');
    expect(dlg).not.toContain('bzs-unlock-code');
    expect(dlg).toContain("buy.dataset.act = 'unlockbuy'");
    /* 文案住语言包：源码断言 key，中文原文在 zh.ts。 */
    expect(dlg).toContain("t('unlock.quota'");
    const zh = read('src/i18n/zh.ts');
    expect(zh).toContain('条额度（笔记 + 划线合计）已用完');
    expect(zh).toContain('已有数据不会被删');
    expect(dlg).not.toContain('篇复习笔记已用完');
  });

  it('锚点滚动只算页体该滚的距离，且夹在可滚范围内', () => {
    /* 去设置 AI：组头 500 / 页体顶 100 / 已滚 50 / 内容 1000 / 视口 400 */
    expect(settingsAnchorScrollTop(500, 100, 50, 1000, 400)).toBe(450);
    /* 组在页体上方：不滚过头 */
    expect(settingsAnchorScrollTop(50, 100, 0, 1000, 400)).toBe(0);
    /* 组太靠底：最多滚到底，不再借外层画框补 */
    expect(settingsAnchorScrollTop(950, 100, 600, 1000, 400)).toBe(600);
  });

  it('手机设置行用类标记，不用 :has（失效会拖累整棵子树）', () => {
    const css = read('src/review/ui/styles/settings-page.css');
    const page = read('src/review/ui/settings-page.ts');
    expect(page).toContain('markMobileSettingRows');
    expect(css).toContain('bzrv-set-toggle');
    expect(css).not.toContain(':has(');
  });

  it('面板画框用 clip 断掉祖先滚动链（hidden 只是不显示滚动条）', () => {
    const css = read('src/review/styles.css');
    /* 分两条写：旧内核不认 clip 时保留 hidden；lint 也不允许同一规则重复 overflow。 */
    const hidden = css.match(/#bzrv-popup\.bzrv-panel-frame\s*\{[^}]*overflow:\s*hidden[^}]*\}/)?.[0] ?? '';
    const clip = css.match(/#bzrv-popup\.bzrv-panel-frame\s*\{[^}]*overflow:\s*clip[^}]*\}/)?.[0] ?? '';
    expect(hidden).toContain('overflow: hidden');
    expect(clip).toContain('overflow: clip');
  });
});
