/* ============================================================
 * 复习设置页 · 1:1 内页布局（src/review/ui/settings-page.ts）
 *
 * 原型 prototypes/settings-page.html 的落地：
 *   .bzs-set-page > 关于条 + .bzs-set-grid(.bzs-set-col × 2) + 通栏快捷键。
 * 内容仍是 reviewSettingsSchema 的真实分组和设置行——只换壳，不碰绑定。
 * 关于条五个出口全部接真功能：外链 / 复制群号 / 支持作者 / 更新日志。
 * ============================================================ */
import type { App } from 'obsidian';
import manifest from '../../../manifest.json';
import { notice } from '../../core/notice';
import { getLicenseState, GROUP_ID, isPaid } from '../../data/entitlement';
import { openExternalUrl, openVideoTutorial, REVIEW_REPO_URL } from './links-bridge';
import { openHotkeySettings, readHotkeys } from '../../core/hotkeys';
import { openPluginMarket, watchPluginAppear } from '../../core/plugin-market';
import { READER_PLUGIN_ID, enableReaderPlugin, openReaderShelf, readReaderInstall, type ReaderInstallState } from '../../core/reader-install';
import { copyReviewGroupId } from './group-bridge';
import { aboutBarHtml, groupColumns, GROUP_SUBTITLES, GROUP_WEIGHTS, orderGroups, pluginGroupHtml, type ReaderPluginState } from './settings-page-pure';
import { setHtml } from './set-html';
import { isChinesePurchase, locale, t, type MsgKey } from '../../i18n';
import type { ReviewDataManager } from '../data';

/** 分组名：schema 里的 name 是内部标识（GROUP_ORDER / 权重 / 锚点都按它走），
 *  只在渲染组头时翻成当前语言。 */
const GROUP_TITLE_KEYS: Record<string, MsgKey> = {
  授权: 'group.license',
  数据: 'group.data',
  界面: 'group.ui',
  检查提醒: 'group.remind',
  划线卡: 'group.cards',
  做题家: 'group.quiz',
  复习节奏: 'group.schedule',
  记忆算法: 'group.algo',
  自动化: 'group.auto',
  AI: 'group.ai',
  探索: 'group.explore',
};

function groupTitleOf(name: string): string {
  const key = GROUP_TITLE_KEYS[name];
  return key ? t(key) : name;
}

/** 同一个容器可能被多次渲染；事件只绑一次，避免点一次激活处理两遍 */
const licenseBound = new WeakSet<HTMLElement>();

/**
 * 「去市场安装」之后那个「等它出现」的观察器。
 *
 * 放模块级而不是函数里：设置页会重绘（切页签、改设置），局部变量的旧定时器
 * 就没人取消了，30 秒内还可能替用户启用一次插件。重绘时在下一次渲染开头收掉。
 */
let readerWatch: (() => void) | null = null;

/**
 * 快捷键行（2026-11-21 照 bz Reader 重做）：
 * 显示每条命令**当前真实绑定**（用户在宿主里改过的也认），没绑就写「未设置」；
 * 点击打开 Obsidian 快捷键页并自动搜索这条命令。不再显示裸命令 ID。
 * 标签在渲染时取 t()，切语言后整页重绘即跟着变。
 */
const HOTKEYS: Array<{ label: () => string; id: string }> = [
  { label: () => t('shortcuts.open'), id: 'bz-review:review-open' },
  { label: () => t('shortcuts.start'), id: 'bz-review:review-start' },
  { label: () => t('shortcuts.add'), id: 'bz-review:review-add' },
  { label: () => t('shortcuts.rate'), id: 'bz-review:review-rate' },
];

function shortcutsHtml(app: App): string {
  const rows = readHotkeys(app, HOTKEYS.map((h) => ({ id: h.id, label: h.label() })))
    .map((r) => {
      const label = r.label;
      const keys = r.keys.length
        ? `<span class="bzs-keylist">${r.keys.map((k) => `<kbd>${k}</kbd>`).join('')}</span>`
        : `<kbd class="is-empty">${t('shortcuts.unset')}</kbd>`;
      return `<button class="bzs-keyrow" type="button" data-hotkey="${r.id}" data-hotkey-query="${label}"><span>${label}</span>${keys}<span class="bzs-sr-only">${t('shortcuts.hint')}</span></button>`;
    })
    .join('');
  const sub = locale() === 'zh' ? ' data-en="Shortcuts"' : '';
  return `<div class="bzs-setgrp wide"><h3${sub}>${t('shortcuts.title')}</h3><div class="bzs-keys">${rows}</div></div>`;
}

/** 打开更新日志：弹窗与数据都按需加载，入口点击才付这 100KB 的代价 */
export async function openReviewChangelog(): Promise<void> {
  const [{ openChangelogNote }, { REVIEW_RELEASES }, { refreshBzrData }, { refreshPatrons }] = await Promise.all([
    import('./changelog-note'),
    import('./changelog-bridge'),
    import('./bzr-data'),
    import('./patrons'),
  ]);
  void refreshBzrData();
  void refreshPatrons();
  openChangelogNote(REVIEW_RELEASES, manifest.version);
}

/** 打开支持作者弹窗（reader 同款 DOM，名单在线拉） */
export async function openReviewSupportDialog(): Promise<void> {
  const { openSupportDialog } = await import('./support-dialog');
  openSupportDialog();
}

/** 安装器状态 → 纯渲染零件只认的四个字段 */
function readerPluginStateOf(s: ReaderInstallState): ReaderPluginState {
  return { installed: s.installed, enabled: s.enabled, broken: s.broken, version: s.version };
}

/**
 * 把真实设置 schema 渲染成原型骨架。
 * 先让 renderSettingsInto 在暂存容器里把 11 组行建好（绑定、显隐、徽标全保留），
 * 再按原型顺序搬进两列，最后把组头换成「序号 + 中文组名 + 英文副标」。
 */
export async function renderReviewSettingsPage(
  container: HTMLElement,
  deps: { app: App; dataManager: ReviewDataManager },
): Promise<void> {
  const [{ reviewSettingsSchema }, { renderSettingsInto }, { markSettingSplitRows }] = await Promise.all([
    import('../settings-schema'),
    import('../../core/settings-schema'),
    import('../../core/settings-split'),
  ]);
  if (!container.isConnected) return;

  /* 磁盘只读一次：已装就显示「打开」，没装显示「安装」。读失败按未装处理，不拦设置页。 */
  let readerState: ReaderInstallState | null = null;
  try {
    readerState = await readReaderInstall(deps.app);
  } catch {
    readerState = null;
  }
  if (!container.isConnected) return;

  /* 分组顺序在渲染层统一：schema 的声明顺序留给别的消费者，界面只认 GROUP_ORDER。
     数据目录里的自动收编紧跟数据，实验功能沉到最后，编号读起来才是顺着走的。 */
  const schema = { ...reviewSettingsSchema(deps) };
  schema.groups = orderGroups(schema.groups);
  const stage = createDiv();
  renderSettingsInto(stage, schema);

  container.classList.add('bzs-set-page');
  container.replaceChildren();

  const license = getLicenseState();
  const about = createDiv();
  /* 徽章用 isPaid() 而不是 license.paid：停用名单命中后 state.paid 还是 true
     （验签过了，只是码被叫停），直接读它会把被封的用户显示成高级版。 */
  setHtml(about, aboutBarHtml(manifest.version, isPaid(), license.name || '', GROUP_ID, isChinesePurchase()));
  if (about.firstElementChild) container.appendChild(about.firstElementChild);
  if (!licenseBound.has(container)) {
    licenseBound.add(container);
    container.addEventListener('bz-review:license-changed', () => {
      if (!container.isConnected) return;
      const current = getLicenseState();
      const fresh = createDiv();
      setHtml(fresh, aboutBarHtml(manifest.version, isPaid(), current.name || '', GROUP_ID, isChinesePurchase()));
      const old = container.querySelector('.bzs-about');
      if (old && fresh.firstElementChild) old.replaceWith(fresh.firstElementChild);
    });
  }

  const grid = createDiv();
  grid.className = 'bzs-set-grid';
  /* 权重取真机实测高度：AI 组 24 行里大多按服务商显隐，按行数算会把左列架空 */
  const [leftNames, rightNames] = groupColumns(
    schema.groups.map((g) => g.name),
    schema.groups.map((g) => GROUP_WEIGHTS[g.name] ?? (g.rows?.length ?? 0) * 45 + 80),
  );
  const cols = [leftNames, rightNames].map((names) => {
    const col = createDiv();
    col.className = 'bzs-set-col';
    grid.appendChild(col);
    return { col, names };
  });

  const groups = Array.from(stage.children) as HTMLElement[];
  groups.forEach((g, i) => {
    const name = schema.groups[i]?.name ?? '';
    g.classList.add('bzs-setgrp');
    /* 「去设置 AI」这类跳转的落点（2026-11-19）：按组名打标，openSettings(anchor)
       据此滚到对应卡片。组名是这里唯一的稳定标识，别另造一套 id。 */
    g.setAttribute('data-group', name);
    const head = g.querySelector<HTMLElement>('.bzrv-settings-group-head');
    if (head) {
      head.replaceChildren();
      const h3 = createEl('h3');
      h3.textContent = groupTitleOf(name);
      /* 英文副标只在中文界面挂：英文界面里组名本身就是英文，再挂一遍会显示两次。 */
      h3.setAttribute('data-en', locale() === 'zh' ? GROUP_SUBTITLES[name] ?? '' : '');
      head.appendChild(h3);
    }
    const target = cols.find((c) => c.names.includes(name))?.col ?? cols[0].col;
    target.appendChild(g);
  });
  container.appendChild(grid);

  /* 插件组（2026-11-20）：通栏，放到两列之下、快捷键之上 */
  const pluginGrp = createDiv();
  setHtml(
    pluginGrp,
    pluginGroupHtml(readerState ? readerPluginStateOf(readerState) : { installed: false, enabled: false, broken: false, version: '' })
  );
  if (pluginGrp.firstElementChild) container.appendChild(pluginGrp.firstElementChild);

  const keys = createDiv();
  setHtml(keys, shortcutsHtml(deps.app));
  if (keys.firstElementChild) container.appendChild(keys.firstElementChild);

  /* 动态显隐后重标两行式（renderSettingsInto 的 refresh 只在 stage 上跑，搬完要补一次） */
  markSettingSplitRows(container);

  /** 装完 / 已装：重画插件组，按钮在「安装 / 打开」之间切换 */
  const refreshPluginGroup = async (): Promise<void> => {
    if (!container.isConnected) return;
    try {
      const state = await readReaderInstall(deps.app);
      const fresh = createDiv();
      setHtml(fresh, pluginGroupHtml(readerPluginStateOf(state)));
      const old = container.querySelector('.bzs-plugin-grp');
      if (old && fresh.firstElementChild) old.replaceWith(fresh.firstElementChild);
    } catch {
      /* 重画失败不影响「已装好」这个事实 */
    }
  };

  /**
   * 未安装：把人送到第三方插件页，搜索词填好（2026-11-29）。
   *
   * 不再自己下载安装——自建安装器绕过社区市场，违反 Obsidian 的规则。
   * 装完若认到了这个插件，就顺手帮用户启用，并重画这张卡。
   */
  /* 上一轮点「去市场安装」留下的观察器：页面重绘过一次就没人再管它了，
     30 秒内还可能触发出一次「帮你启用」。进来先收掉，反正新的一张卡
     会重新挂。 */
  readerWatch?.();
  readerWatch = null;
  const goReaderMarket = (): void => {
    openPluginMarket(deps.app, 'bz Reader');
    notice(t('notice.reader.market'), 'info');
    readerWatch?.();
    readerWatch = watchPluginAppear(deps.app, READER_PLUGIN_ID, () => {
      readerWatch = null;
      void enableReaderPlugin(deps.app).then(() => refreshPluginGroup());
    });
  };

  container.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    const act = target?.closest<HTMLElement>('[data-act]');
    if (act && container.contains(act)) {
      switch (act.dataset.act) {
        case 'aboutgithub':
          openExternalUrl(REVIEW_REPO_URL);
          return;
        case 'aboutvideo':
          openVideoTutorial();
          return;
        case 'copygroup':
          void copyReviewGroupId();
          return;
        case 'support':
          void openReviewSupportDialog();
          return;
        case 'changelog':
          void openReviewChangelog();
          return;
        case 'readerinstall':
          goReaderMarket();
          return;
        case 'readeropen':
          if (!openReaderShelf(deps.app)) {
            notice(t('notice.reader.shelfNotReady'), 'info');
          }
          return;
        /* 已装未启用（2026-11-21）：空态引导过来的落点，点一下直接启用，不用再翻三方插件页 */
        case 'readerenable':
          void (async () => {
            const btn = act as HTMLButtonElement;
            if (btn.dataset.busy === '1') return;
            btn.dataset.busy = '1';
            btn.disabled = true;
            const ok = await enableReaderPlugin(deps.app);
            await refreshPluginGroup();
            notice(
              ok
                ? 'bz reader 已启用，回到空态再点「从 bz reader 加入复习」即可'
                : '没能自动启用：到第三方插件里把 bz reader 打开',
              ok ? 'success' : 'warning'
            );
          })();
          return;
      }
    }
    const key = target?.closest<HTMLElement>('[data-hotkey]');
    if (key && container.contains(key)) {
      openHotkeySettings(deps.app, key.dataset.hotkeyQuery || key.textContent || '');
    }
  });
}
