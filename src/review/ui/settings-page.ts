/* ============================================================
 * 复习设置页 · 与 bz Reader 同一套版式（src/review/ui/settings-page.ts）
 *
 * 2026-12-02 折叠化：
 *   .bzs-set-page > 品牌头 + .bzs-set-folds（一列折叠组）。
 * 组头一行交代「图标 · 组名 · 当前值 · 项数 · 箭头」，收起时整页只剩
 * 十几行；点开才铺内容。折叠状态记在模块级 FOLD_OPEN——改任一设置都会
 * 重绘摘要，状态若挂在 DOM 上会被冲掉。
 *
 * 内容仍是 reviewSettingsSchema 的真实分组和设置行——只换壳，不碰绑定。
 * 品牌头五个出口全部接真功能：外链 / 复制群号 / 支持作者 / 更新日志。
 * ============================================================ */
import { setIcon, type App } from 'obsidian';
import manifest from '../../../manifest.json';
import { notice } from '../../core/notice';
import { getLicenseState, isPaid, licenseTierText } from '../../data/entitlement';
import { tryGetSettings } from '../../core/settings-provider';
import { currentQqGroupNumber } from './bzr-data';
import { openExternalUrl, openVideoTutorial, REVIEW_REPO_URL } from './links-bridge';
import { openHotkeySettings, readHotkeys } from '../../core/hotkeys';
import { openPluginMarket, watchPluginAppear } from '../../core/plugin-market';
import { READER_PLUGIN_ID, enableReaderPlugin, openReaderShelf, readReaderInstall, type ReaderInstallState } from '../../core/reader-install';
import { copyReviewGroupId } from './group-bridge';
import { aboutBarHtml, foldHeadHtml, GROUP_ICONS, GROUP_IDS, groupSummary, orderGroups, pluginGroupHtml, type ReaderPluginState } from './settings-page-pure';
import { setHtml } from './set-html';
import { isChinesePurchase, t, type MsgKey } from '../../i18n';
import { getProviderDescriptor, providerLabelOf } from '../../core/ai';
import type { ReviewDataManager } from '../data';

/** 分组名：schema 里的 name 是内部标识（GROUP_ORDER / 权重 / 锚点都按它走），
 *  只在渲染组头时翻成当前语言。 */
const GROUP_TITLE_KEYS: Record<string, MsgKey> = {
  授权: 'group.license',
  数据: 'group.data',
  界面: 'group.ui',
  检查提醒: 'group.remind',
  划线卡: 'group.cards',
  挖空卡: 'group.cloze',
  做题卡: 'group.quiz',
  复习节奏: 'group.schedule',
  记忆算法: 'group.algo',
  自动加入: 'group.auto',
  AI: 'group.ai',
  导入: 'group.import',
};

function groupTitleOf(name: string): string {
  const key = GROUP_TITLE_KEYS[name];
  return key ? t(key) : name;
}

/** 同一个容器可能被多次渲染；事件只绑一次，避免点一次激活处理两遍 */
const licenseBound = new WeakSet<HTMLElement>();
/** 摘要 / 折叠的监听也只绑一次（容器会被复用） */
const summaryBound = new WeakSet<HTMLElement>();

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

/**
 * 快捷键组（2026-12-02 改折叠组）：组头只写「快捷键 · 项数」，点开才铺四行。
 *
 * 折叠状态与其它组同一份 FOLD_OPEN；`open` 由调用方传入，重绘时不会把
 * 用户刚点开的那一组收回去。
 */
function shortcutsGroupHtml(app: App, open: boolean): string {
  const rows = readHotkeys(app, HOTKEYS.map((h) => ({ id: h.id, label: h.label() })))
    .map((r) => {
      const label = r.label;
      const keys = r.keys.length
        ? `<span class="bzs-keylist">${r.keys.map((k) => `<kbd>${k}</kbd>`).join('')}</span>`
        : `<kbd class="is-empty">${t('shortcuts.unset')}</kbd>`;
      return `<button class="bzs-keyrow" type="button" data-hotkey="${r.id}" data-hotkey-query="${label}"><span>${label}</span>${keys}<span class="bzs-sr-only">${t('shortcuts.hint')}</span></button>`;
    })
    .join('');
  return `<div class="bzs-setgrp bzs-fold${open ? ' is-open' : ''}" id="bz-set-keys" data-group="快捷键">
      ${foldHeadHtml({
        id: 'keys',
        title: t('shortcuts.title'),
        summary: t('settings.fold.items', { n: String(HOTKEYS.length) }),
        count: HOTKEYS.length,
        open,
      })}
      <div class="bzs-foldbody"><div class="bzs-foldinner"><div class="bzs-foldpad"><div class="bzs-keys">${rows}</div></div></div></div>
    </div>`;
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
 * 展开着的组（2026-12-02）。
 *
 * 折叠状态放模块级 Set，不放设置：它只是「这次浏览看到哪」的临时状态，
 * 不该落盘（换台设备不该继承另一半的翻阅位置）。放模块级的理由：改设置会
 * 刷新摘要与项数，状态若挂在 DOM 上会被一起冲掉——用户刚点开一组、改个
 * 开关，整页又全收起来了。
 *
 * **默认全收起**：设置项多，一屏先看十几个组名比先看一堵墙好。
 */
const FOLD_OPEN = new Set<string>();

/** 组内可数的设置行。
 *
 * 纯操作行（如「添加监听文件夹」按钮行）与 reader 的 rows 口径一致，默认不计；
 * 但如果一组里**只有**操作行（P15：「导入」组只剩一颗「从 Anki 导入」按钮），
 * 再排除就会在组头显示「0 项」——组里明明有东西。这种退化情况把操作行也计入。
 */
function countRows(root: HTMLElement): number {
  const items = [...root.querySelectorAll<HTMLElement>('.setting-item')];
  const settings = items.filter((el) => !el.classList.contains('bz-setting-action-row'));
  return settings.length > 0 ? settings.length : items.length;
}

/** 展开 / 收起一组；状态同步进 FOLD_OPEN，重绘后还在 */
function toggleFold(head: HTMLElement): void {
  const grp = head.closest<HTMLElement>('.bzs-setgrp');
  if (!grp) return;
  const open = !grp.classList.contains('is-open');
  grp.classList.toggle('is-open', open);
  head.setAttribute('aria-expanded', String(open));
  const id = String(head.dataset.k || '');
  if (open) FOLD_OPEN.add(id);
  else FOLD_OPEN.delete(id);
}

/**
 * 把真实设置 schema 渲染成折叠骨架。
 * 先让 renderSettingsInto 在暂存容器里把各组行建好（绑定、显隐、徽标全保留），
 * 再按阅读顺序改造成一列折叠组：组头换「图标 + 组名 + 当前值 + 项数 + 箭头」，
 * 原组体收进 0fr 的折叠轨道里。
 */
/**
 * 给设置行打手机排版标记（CSS 不用 :has()）：
 * - bzrv-set-toggle：右侧是开关，保持一行；
 * - bzrv-set-input：有文本/下拉/分段控件，控件铺满；
 * - bzrv-set-action：有按钮（含 Obsidian 的 extra-setting-button）；
 * - bzrv-set-buttons：只有按钮，动作靠右。
 */
function markMobileSettingRows(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('.setting-item').forEach((item) => {
    const control = item.querySelector<HTMLElement>('.setting-item-control');
    if (!control) return;
    const toggle = !!control.querySelector('.checkbox-container');
    const input = !!control.querySelector(
      'input:not([type="checkbox"]):not([type="range"]), select, textarea, .bzrv-segmented',
    );
    const action = !!control.querySelector('button, .extra-setting-button');
    item.classList.toggle('bzrv-set-toggle', toggle);
    item.classList.toggle('bzrv-set-input', input);
    item.classList.toggle('bzrv-set-action', action);
    item.classList.toggle('bzrv-set-buttons', action && !input && !toggle);
  });
}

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
     数据目录里的自动收编紧跟数据，实验功能沉到最后。 */
  const schema = { ...reviewSettingsSchema(deps) };
  schema.groups = orderGroups(schema.groups);
  const iconOf = new Map(schema.groups.map((g) => [g.name, String((g as { icon?: string }).icon || '')]));
  const stage = createDiv();
  renderSettingsInto(stage, schema);

  container.classList.add('bzs-set-page');
  container.replaceChildren();

  const license = getLicenseState();
  const about = createDiv();
  /* 徽章用 isPaid() 而不是 license.paid：停用名单命中后 state.paid 还是 true
     （验签过了，只是码被叫停），直接读它会把被封的用户显示成高级版。 */
  setHtml(about, aboutBarHtml(manifest.version, isPaid(), license.name || '', currentQqGroupNumber(), isChinesePurchase()));
  if (about.firstElementChild) container.appendChild(about.firstElementChild);
  if (!licenseBound.has(container)) {
    licenseBound.add(container);
    container.addEventListener('bz-review:license-changed', () => {
      if (!container.isConnected) return;
      const current = getLicenseState();
      const fresh = createDiv();
      setHtml(fresh, aboutBarHtml(manifest.version, isPaid(), current.name || '', currentQqGroupNumber(), isChinesePurchase()));
      const old = container.querySelector('.bzs-about');
      if (old && fresh.firstElementChild) old.replaceWith(fresh.firstElementChild);
      refreshSummaries();
    });
  }

  const folds = createDiv();
  folds.className = 'bzs-set-folds';
  container.appendChild(folds);

  /* 摘要：授权组读授权结论，其余组读设置快照（每次调用都读最新值）。
     P16：AI 组摘要显示服务商的**显示名**（DeepSeek），不是落盘的 id（deepseek）。 */
  const summaryOf = (name: string): string => {
    if (name === '授权') return licenseTierText();
    const settings = tryGetSettings();
    if (!settings) return groupSummary(name, {});
    if (name !== 'AI' || !settings.aiProvider) return groupSummary(name, settings);
    return groupSummary(name, {
      ...settings,
      aiProviderLabel: providerLabelOf(getProviderDescriptor(settings.aiProvider)),
    });
  };

  const groups = Array.from(stage.children) as HTMLElement[];
  groups.forEach((g, i) => {
    const name = schema.groups[i]?.name ?? '';
    const id = GROUP_IDS[name] ?? `g${i}`;
    const open = FOLD_OPEN.has(id);
    g.classList.add('bzs-setgrp', 'bzs-fold');
    if (open) g.classList.add('is-open');
    g.id = `bz-set-${id}`;
    /* 「去设置 AI」这类跳转的落点（2026-11-19）：按组名打标，openSettings(anchor)
       据此滚到对应卡片。组名是这里唯一的稳定标识，别另造一套 id。 */
    g.setAttribute('data-group', name);

    /* 原组体先取出来，再把组头换成折叠头 */
    const body = g.querySelector<HTMLElement>('.bzrv-settings-group-body');
    const pad = createDiv();
    pad.className = 'bzs-foldpad';
    if (body) {
      while (body.firstChild) pad.appendChild(body.firstChild);
    }
    const oldHead = g.querySelector<HTMLElement>('.bzrv-settings-group-head');
    const headHost = createDiv();
    setHtml(
      headHost,
      foldHeadHtml({
        id,
        title: groupTitleOf(name),
        summary: summaryOf(name),
        count: name === '自动加入' ? -1 : countRows(pad),
        open,
      }),
    );
    const head = headHost.firstElementChild;
    if (oldHead && head) oldHead.replaceWith(head);
    const ico = g.querySelector<HTMLElement>('.bzs-foldico');
    if (ico) setIcon(ico, iconOf.get(name) || GROUP_ICONS[name] || 'settings');

    const bodyWrap = createDiv();
    bodyWrap.className = 'bzs-foldbody';
    const inner = createDiv();
    inner.className = 'bzs-foldinner';
    inner.appendChild(pad);
    bodyWrap.appendChild(inner);
    if (body) body.replaceWith(bodyWrap);
    else g.appendChild(bodyWrap);

    folds.appendChild(g);
  });

  /* 插件组（2026-11-20）：已装 / 未装 / 未启用三态，做成折叠组 */
  const pluginGrp = createDiv();
  setHtml(
    pluginGrp,
    pluginGroupHtml(
      readerState ? readerPluginStateOf(readerState) : { installed: false, enabled: false, broken: false, version: '' },
      FOLD_OPEN.has('plugins'),
    ),
  );
  if (pluginGrp.firstElementChild) {
    const grpEl = pluginGrp.firstElementChild as HTMLElement;
    folds.appendChild(grpEl);
    /* 先 append 再查图标会查到（组已移出临时容器），这里直接在组上查 */
    const ico = grpEl.querySelector<HTMLElement>('.bzs-foldico');
    if (ico) setIcon(ico, GROUP_ICONS['插件'] || 'puzzle');
  }

  const keys = createDiv();
  setHtml(keys, shortcutsGroupHtml(deps.app, FOLD_OPEN.has('keys')));
  if (keys.firstElementChild) {
    const grpEl = keys.firstElementChild as HTMLElement;
    folds.appendChild(grpEl);
    const ico = grpEl.querySelector<HTMLElement>('.bzs-foldico');
    if (ico) setIcon(ico, GROUP_ICONS['快捷键'] || 'keyboard');
  }

  /* 动态显隐后重标两行式（renderSettingsInto 的 refresh 只在 stage 上跑，搬完要补一次） */
  markSettingSplitRows(container);
  /* 手机排版行型：开关行保持左右，其余上下排；带输入/按钮的行再细分。
     用类而不是 :has()，避免选择器失效时整棵子树重算（仓库 CSS 禁令）。 */
  markMobileSettingRows(container);

  /**
   * 改完任一设置后刷新组头摘要与项数。
   *
   * 只改文字，不重绘整页：折叠状态、输入框焦点与滚动位置都保住。授权结论
   * 变化时 license-changed 会先重画品牌头，再走这里把「授权」组摘要跟上。
   *
   * 插件 / 快捷键两组的摘要是「安装状态 / 条数」，不读设置快照；这里跳过，
   * 否则会被 groupSummary 的默认空串抹掉。
   */
  function refreshSummaries(): void {
    if (!container.isConnected) return;
    container.querySelectorAll<HTMLElement>('.bzs-setgrp[data-group]').forEach((grp) => {
      const name = grp.getAttribute('data-group') || '';
      const id = grp.id.replace(/^bz-set-/, '');
      if (id === 'plugins' || id === 'keys') return;
      const sumEl = grp.querySelector<HTMLElement>('.bzs-foldsum');
      const pad = grp.querySelector<HTMLElement>('.bzs-foldpad');
      if (sumEl) {
        const text = summaryOf(name);
        sumEl.textContent = text;
        sumEl.hidden = !text;
      }
      const numEl = grp.querySelector<HTMLElement>('.bzs-foldnum');
      if (numEl && pad) numEl.textContent = String(countRows(pad));
    });
  }

  if (!summaryBound.has(container)) {
    summaryBound.add(container);
    container.addEventListener('change', () => window.setTimeout(refreshSummaries, 0));
    container.addEventListener('click', () => window.setTimeout(refreshSummaries, 0));
    /* 自动加入整块是自定义 DOM，异步动作（选完目录、确认收编、改策略）结束后
       不一定有 click 冒泡到设置页；由块自己发这个事件，组头摘要才跟得上。 */
    container.addEventListener('bz-review:auto-changed', () => window.setTimeout(refreshSummaries, 0));
    /* 组头是 role=button 的 div：键盘 Enter / 空格也要能开合 */
    container.addEventListener('keydown', (e) => {
      const head = (e.target as HTMLElement | null)?.closest<HTMLElement>('.bzs-foldhead');
      if (!head || !container.contains(head)) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      toggleFold(head);
    });
  }

  /** 装完 / 已装：重画插件组，按钮在「安装 / 打开」之间切换 */
  const refreshPluginGroup = async (): Promise<void> => {
    if (!container.isConnected) return;
    try {
      const state = await readReaderInstall(deps.app);
      const fresh = createDiv();
      setHtml(fresh, pluginGroupHtml(readerPluginStateOf(state), FOLD_OPEN.has('plugins')));
      const old = container.querySelector('#bz-set-plugins');
      if (old && fresh.firstElementChild) {
        const ico = fresh.querySelector<HTMLElement>('.bzs-foldico');
        if (ico) setIcon(ico, GROUP_ICONS['插件'] || 'puzzle');
        old.replaceWith(fresh.firstElementChild);
      }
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
        case 'setfold':
          toggleFold(act);
          return;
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
              ok ? t('plugin.enableOk') : t('plugin.enableFailed'),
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
