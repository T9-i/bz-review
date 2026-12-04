/* ============================================================
 * 复习设置页 · 纯渲染零件（src/review/ui/settings-page-pure.ts）
 *
 * 只吃参数、吐字符串/数组，不 import obsidian、不碰全局。
 *
 * 2026-12-02 折叠化（与 bz Reader 同一套版式）：
 *   · 两列列流与编号 / 英文副标一起退场，改成一列折叠组；
 *   · 组头一行交代「图标 · 组名 · 当前值 · 项数 · 箭头」，收起时整页只剩
 *     十几行，点开才铺内容；
 *   · 关于条改成品牌头：铜底卡片图标 + bz Review + 版本 + 授权徽章 + 出口。
 * 读屏名字一律走 bzs-sr-only，不挂 title / aria-label（仓库禁令）。
 * 文案走 `../../i18n/strings`（纯核心，不拉 obsidian）。
 * ============================================================ */
import { t } from '../../i18n/strings';
import { autoSummaryText } from '../auto/auto-format';
import { readAutoConfig, type AutoExclusion, type AutoFolder, type AutoPolicy } from '../auto/auto-config';

/**
 * 设置页分组的阅读顺序（单列自上而下）。
 *
 * 授权 → 数据 → 自动加入 → 检查提醒 → 界面（先账号、数据、自动收编与提醒，再外观）
 * → 划线卡 → 挖空卡 → 做题家（怎么把内容做成卡、挖空怎么考）
 * → 复习节奏 → 记忆算法 → AI → 导入（怎么复习、算间隔，最后是导入与进阶）。
 */
export const GROUP_ORDER: readonly string[] = [
  '授权', '数据', '自动加入', '检查提醒', '界面',
  '划线卡', '挖空卡', '做题家', '复习节奏', '记忆算法', 'AI', '导入',
] as const;

/** 按 GROUP_ORDER 重排（未知组保持相对顺序追加在末尾），返回新数组，不改入参。 */
export function orderGroups<T extends { name: string }>(groups: readonly T[]): T[] {
  const rank = (name: string): number => {
    const i = GROUP_ORDER.indexOf(name);
    return i === -1 ? GROUP_ORDER.length : i;
  };
  return groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => rank(a.g.name) - rank(b.g.name) || a.i - b.i)
    .map((x) => x.g);
}

/**
 * 组名 → 折叠 id（落点 `bz-set-<id>`，与 reader 的 `bz-set-<id>` 同口径）。
 *
 * id 只做锚点与折叠状态的键，不参与文案；改名不影响已存状态——状态只活在
 * 本次会话里，本来也不落盘。
 */
export const GROUP_IDS: Record<string, string> = {
  授权: 'lic',
  数据: 'data',
  界面: 'ui',
  检查提醒: 'remind',
  划线卡: 'cards',
  挖空卡: 'cloze',
  做题家: 'quiz',
  复习节奏: 'schedule',
  记忆算法: 'algo',
  自动加入: 'auto',
  AI: 'ai',
  导入: 'import',
  插件: 'plugins',
  快捷键: 'keys',
};

/**
 * 不在 schema 里的两组（插件 / 快捷键）的图标。schema 组自带 `icon`，
 * 页面渲染时以 schema 为准，这里只补两枚缺口。
 */
export const GROUP_ICONS: Record<string, string> = {
  插件: 'puzzle',
  快捷键: 'keyboard',
};

/** 摘要读的设置面：结构化类型，pure 模块不 import settings.ts（那边带 obsidian 侧效果） */
export interface SummarySource {
  storagePath?: string;
  accent?: string;
  reviewPanelMode?: string;
  enableAutoNotify?: boolean;
  reviewCardDefaultMethod?: string;
  reviewClozeStyle?: string;
  forceQuizForReview?: boolean;
  reviewDailyLimit?: number;
  reviewNewLimit?: number;
  reviewEnableFit?: boolean;
  reviewRThreshold?: number;
  reviewWatchedFolders?: string[];
  reviewExcludedNotes?: string[];
  /** 自动加入 2026-12-04：目录对象 / 全局策略 / 例外记录（缺省时按旧字段迁移） */
  reviewAutoFolders?: AutoFolder[];
  reviewAutoPolicy?: AutoPolicy;
  reviewAutoExcluded?: AutoExclusion[];
  aiProvider?: string;
  /** 当前服务商的显示名（P16：组头摘要显示 DeepSeek 而不是落盘 id deepseek；
   *  由页面层从 provider 注册表取，pure 模块不 import obsidian / 注册表） */
  aiProviderLabel?: string;
}

/** 强调色档位的短名（摘要用；与界面组的分段按钮同一套词） */
function accentSummary(v: string | undefined): string {
  switch (v) {
    case 'indigo':
      return t('settings.ui.accentIndigo');
    case 'moss':
      return t('settings.ui.accentMoss');
    case 'copper':
      return t('settings.ui.accentCopper');
    default:
      return t('settings.ui.accentAuto');
  }
}

/** 打开方式的短名（摘要用） */
function openModeSummary(v: string | undefined): string {
  return v === 'popup' ? t('settings.ui.openPopup') : t('settings.ui.openNative');
}

/**
 * 组头摘要：收起时也交代这一组的现状（「铜金 · 面板」）。
 *
 * 只放「一眼能读懂的当前值」，不放解释；没有合适短句的组（导入）返回空串，
 * 组头就只显示组名——硬凑一句反而多一行噪音。
 */
export function groupSummary(name: string, s: SummarySource): string {
  switch (name) {
    case '数据':
      return String(s.storagePath || 'bz-review/storage');
    case '界面':
      return `${accentSummary(s.accent)} · ${openModeSummary(s.reviewPanelMode)}`;
    case '检查提醒':
      return s.enableAutoNotify === false ? t('settings.fold.sum.off') : t('settings.fold.sum.on');
    case '划线卡':
      switch (s.reviewCardDefaultMethod) {
        case 'flashcard':
          return t('mode.flashcard');
        case 'quiz':
          return t('mode.quiz');
        case 'cloze':
          return t('mode.cloze');
        default:
          return t('settings.fold.sum.manual');
      }
    case '挖空卡':
      return s.reviewClozeStyle === 'veil' ? t('settings.cloze.veil') : t('settings.cloze.input');
    case '做题家':
      return s.forceQuizForReview === false ? t('settings.fold.sum.off') : t('settings.fold.sum.on');
    case '复习节奏': {
      const n = Number(s.reviewDailyLimit) || 0;
      return n > 0 ? t('settings.fold.sum.daily', { n: String(n) }) : t('settings.fold.sum.unlimited');
    }
    case '记忆算法':
      return s.reviewEnableFit === false ? t('settings.fold.sum.off') : t('settings.fold.sum.on');
    case '自动加入':
      return autoSummaryText(readAutoConfig(s));
    case 'AI':
      /* P16：摘要用 provider 的显示名；页面没传显示名时退回 id（老调用/测试兼容） */
      return s.aiProviderLabel || (s.aiProvider ? String(s.aiProvider) : t('settings.fold.sum.unset'));
    default:
      return '';
  }
}

/** 统一转义（组名 / 摘要 / 版本号都从这里过） */
const esc = (s: string | number | null | undefined): string =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* 折叠箭头：与 reader 的 ico('chevron') 同形（15px 描边箭头，展开时 CSS 转 180°） */
const CHEVRON_SVG =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="m6 9 6 6 6-6"/></svg>';

/** 品牌头图标：两张叠起来的卡片（「复习卡」；reader 用书页，这里用卡） */
const BRAND_SVG =
  '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3" y="6" width="13" height="15" rx="2.5"/>' +
  '<path d="M7.5 6V4.5A2.5 2.5 0 0 1 10 2h8a2.5 2.5 0 0 1 2.5 2.5v11A2.5 2.5 0 0 1 18 18h-2"/>' +
  '<path d="M7 11h4.5M7 15h4.5"/></svg>';

const GITHUB_SVG =
  '<svg class="ic" viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">' +
  '<path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.4-4-1.4-.6-1.4-1.4-1.8-1.4-1.8-1.1-.8.1-.8.1-.8 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-5.9 0-1.3.5-2.4 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.4 11.4 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3z"/></svg>';
const VIDEO_SVG =
  '<svg class="ic" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
  '<rect x="2.8" y="5" width="18.4" height="14" rx="3.2"/><path d="M10.3 9.4 15 12l-4.7 2.6z" fill="currentColor" stroke="none"/></svg>';
const GROUP_SVG =
  '<svg class="ic" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
  '<path d="M20.5 11.4a7.9 7.9 0 0 1-8.5 7.9 8.6 8.6 0 0 1-3.5-.8L4.6 20.4l1.5-4A7.7 7.7 0 0 1 4 11.4 7.9 7.9 0 0 1 12.2 3.5a7.9 7.9 0 0 1 8.3 7.9Z"/>' +
  '<path d="M9 11.5h.01M12.2 11.5h.01M15.4 11.5h.01"/></svg>';
const HEART_SVG =
  '<svg class="ic" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
  '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
const HISTORY_SVG =
  '<svg class="ic" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
  '<path d="M3.4 12a8.6 8.6 0 1 0 2.9-6.4L3.4 8"/><path d="M3.2 3.4v4.9h4.9"/><path d="M12 7.4v5l3.1 2"/></svg>';

/**
 * 品牌头 HTML（通栏，位于折叠组之上）。
 *
 * 2026-12-02 与 reader 同款：铜底卡片图标 + 品牌名与版本 + 授权徽章 + 五个出口。
 * 身份徽章三种：赞助人（带昵称则用昵称）/ 高级版 / 基础版，与 reader 同一口径。
 *
 * `chinese` = 真简体用户（与购买分流同一判定）：只有简体界面才挂「视频教程 +
 * QQ 交流群」两个中文生态出口，其余语言只留 GitHub / 支持作者 / 更新日志。
 */
export function aboutBarHtml(
  version: string,
  paid: boolean,
  name: string,
  groupId = '1130883117',
  chinese = true,
): string {
  const label = paid ? (name ? esc(name) : t('about.pro')) : t('about.base');
  const cls = `bzs-about-badge${paid ? '' : ' is-base'}`;
  const seal = paid ? '<span class="seal">✦</span>' : '';
  const sr = paid ? `<span class="bzs-sr-only">${esc(name ? t('about.patron') : t('about.pro'))}</span>` : '';
  return `<div class="bzs-setgrp wide bzs-about">
      <h3>${esc(t('settings.about'))}</h3>
      <span class="bzs-about-logo">${BRAND_SVG}</span>
      <span class="bzs-about-t"><b>bz Review</b><span class="bzs-about-ver">v${esc(version)}</span></span>
      <span class="${cls}">${seal}${sr}<span class="bzs-about-badgetx">${label}</span></span>
      <span class="sp"></span>
      <span class="bzs-about-links">
      <button class="bzs-about-link" type="button" data-act="aboutgithub">${GITHUB_SVG}<b>GitHub</b><span class="bzs-sr-only">${esc(t('about.githubSr'))}</span></button>
      ${
        chinese
          ? `<span class="dot"></span>
      <button class="bzs-about-link" type="button" data-act="aboutvideo">${VIDEO_SVG}<b>${esc(t('about.video'))}</b><span class="bzs-sr-only">${esc(t('about.videoSr'))}</span></button>
      <span class="dot"></span>
      <button class="bzs-about-link" type="button" data-act="copygroup">${GROUP_SVG}<b>${esc(t('about.group'))}</b><i>${esc(groupId)}</i><span class="bzs-sr-only">${esc(t('about.copyGroupSr'))}</span></button>
      <span class="dot"></span>`
          : ''
      }
      <button class="bzs-about-link" type="button" data-act="support">${HEART_SVG}<b>${esc(t('settings.about.support'))}</b><span class="bzs-sr-only">${esc(t('settings.about.supportTip'))}</span></button>
      <span class="dot"></span>
      <button class="bzs-about-link" type="button" data-act="changelog">${HISTORY_SVG}<b>${esc(t('settings.about.changelog'))}</b><span class="bzs-sr-only">${esc(t('settings.about.changelogTip'))}</span></button>
      </span>
    </div>`;
}

export interface FoldHeadOptions {
  /** 折叠落点 id（`bz-set-<id>` 的后半段） */
  id: string;
  title: string;
  /** 收起时也看得见的当前值；空串不渲染 */
  summary?: string;
  /** 组内设置项数；传负数 = 这组不显示项数（专用整块界面自己报数） */
  count: number;
  open: boolean;
  /** 组头右侧的「看教程」按钮 HTML（可选） */
  tut?: string;
}

/**
 * 折叠组头（与 reader 的 `.bzs-foldhead` 同结构）。
 *
 * 四项：图标 / 组名 + 摘要 / 项数 / 箭头。图标位留空（`data-fold-icon`），
 * 由页面用 Obsidian 的 setIcon 填——pure 模块不 import obsidian。
 */
export function foldHeadHtml(o: FoldHeadOptions): string {
  return `<div class="bzs-foldhead" role="button" tabindex="0" data-act="setfold" data-k="${esc(o.id)}" aria-expanded="${o.open}">
      <span class="bzs-foldico"></span>
      <div class="bzs-foldtx"><h3>${esc(o.title)}</h3>${o.summary ? `<span class="bzs-foldsum">${esc(o.summary)}</span>` : ''}</div>
      ${o.tut || ''}
      ${o.count >= 0 ? `<span class="bzs-foldnum">${o.count}</span>` : ''}
      <span class="bzs-foldchev">${CHEVRON_SVG}</span>
    </div>`;
}

export interface ReaderPluginState {
  installed: boolean;
  enabled: boolean;
  broken: boolean;
  version: string;
}

const READER_ICON_SVG =
  '<svg class="ic" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">' +
  '<path d="M12 6c-2.2-1.6-5-1.9-8-1.3v13c3-.6 5.8-.3 8 1.3 2.2-1.6 5-1.9 8-1.3v-13c-3-.6-5.8-.3-8 1.3Z"/><path d="M12 6v13"/></svg>';
const DOWNLOAD_SVG =
  '<svg class="ic" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
  '<path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16"/></svg>';

/** 插件组的状态摘要（收起时显示「已安装 / 未启用 / 未安装」） */
function pluginSummary(reader?: ReaderPluginState): string {
  if (!reader?.installed || reader?.broken) return t('settings.fold.sum.notInstalled');
  return reader.enabled ? t('settings.fold.sum.installed') : t('settings.fold.sum.disabled');
}

/**
 * 插件组 HTML（2026-12-02 改折叠组）：
 * 未装 → 「安装」，点击后把人送到插件市场；已装未启用 → 「启用」；
 * 已装已启用 → 「打开」，点击直接开 bz Reader 书架。
 */
export function pluginGroupHtml(reader?: ReaderPluginState, open = false): string {
  const installed = !!reader?.installed && !reader?.broken;
  const enabled = installed && !!reader?.enabled;
  const version = String(reader?.version || '').replace(/[^\w.+-]/g, '');
  const desc = installed
    ? t('plugin.readerInstalled', {
        version: version ? ` v${version}` : '',
        disabled: reader?.enabled ? '' : t('plugin.disabledNote'),
      }) + t('plugin.readerDesc')
    : t('plugin.readerDesc');
  /* 三态动作：未装 → 安装；装了没启用 → 启用；启用中 → 打开（2026-11-21 master 新增「启用」）。 */
  const act = !installed ? 'readerinstall' : enabled ? 'readeropen' : 'readerenable';
  const label = !installed
    ? t('plugin.installMarket')
    : enabled
      ? t('plugin.open')
      : t('plugin.enable');
  return `<div class="bzs-setgrp bzs-fold${open ? ' is-open' : ''}" id="bz-set-plugins" data-group="插件">
      ${foldHeadHtml({ id: 'plugins', title: t('plugin.title'), summary: pluginSummary(reader), count: 1, open })}
      <div class="bzs-foldbody"><div class="bzs-foldinner"><div class="bzs-foldpad">
        <div class="bzs-cap is-on">
          <span class="bzs-capico">${READER_ICON_SVG}</span>
          <div class="bzs-capmain">
            <div class="bzs-cap-t"><b>bz Reader</b><span class="bzs-capchip">${esc(t('plugin.readerChip'))}</span></div>
            <p>${esc(desc)}</p>
            <div class="bzs-captags"><span class="bzs-tag">${esc(t('plugin.tag.formats'))}</span><span class="bzs-tag">${esc(t('plugin.tag.qa'))}</span><span class="bzs-tag">${esc(t('plugin.tag.tts'))}</span></div>
            <div class="bzs-capfoot">
              <button class="bzs-btn sm pri" type="button" data-act="${act}">${DOWNLOAD_SVG}<span class="bzs-btn-label">${label}</span></button>
            </div>
          </div>
        </div>
      </div></div></div>
    </div>`;
}

/**
 * 设置页锚点滚动的目标位置（2026-12-04）。
 *
 * 只算「页体自己该滚多少」，不把外层画框算进来：页体滚不到顶时，
 * 浏览器若接着去滚外层，顶栏会被裁掉、底部留一大片空白，
 * 手机还没有手势能滚回来（真机：去设置 AI 复现）。
 * 入参全是 DOMRect / 尺寸数字，纯函数好测；结果夹在 [0, 可滚到底]。
 */
export function settingsAnchorScrollTop(
  groupTop: number,
  bodyTop: number,
  bodyScrollTop: number,
  bodyScrollHeight: number,
  bodyClientHeight: number,
): number {
  const want = groupTop - bodyTop + bodyScrollTop;
  const max = Math.max(0, bodyScrollHeight - bodyClientHeight);
  return Math.min(Math.max(0, want), max);
}
