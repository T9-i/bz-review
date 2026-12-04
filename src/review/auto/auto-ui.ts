/* ============================================================
 * 自动加入 · 设置页整块（2026-12-04 重做）
 *
 * 一个 custom 行铺完三段：
 *   1. 监控的文件夹（可展开详情：策略 / 收编 / 暂停 / 移除 / 已加入清单）
 *   2. 新笔记怎么办（自动加入 / 先问我 / 只提醒）
 *   3. 例外清单（按目录分组，可恢复；未归类可清空）
 *
 * 布局只用流式排版：不设固定高度、不靠百分比宽度互相打架；窄屏整行换行。
 * 文案全部 textContent 落 DOM（不拼 HTML），路径超长靠 CSS 省略。
 * ========================================================== */
import { setIcon, type App } from 'obsidian';
import { notifySaveError } from '../../core/notice';
import { onDomainEvent } from '../../core/domain-bus';
import { pickFolderNative } from '../../core/folder-pick';
import { t } from '../../i18n/strings';
import type { ReviewDataManager, ReviewItem } from '../data';
import { notePathOfItem } from '../item-path';
import {
  autoCounter,
  effectivePolicy,
  folderBaseName,
  folderOfPath,
  type AutoConfig,
  type AutoFolder,
  type AutoFolderPolicy,
  type AutoPolicy,
} from './auto-config';
import {
  addWatchedFolder,
  AUTO_CHANGED,
  clearOrphanExclusions,
  currentAutoConfig,
  openIntakeForFolder,
  relocateFolderAction,
  removeWatchedFolderAction,
  restoreExclusion,
  setFolderPolicy,
  setGlobalPolicy,
  toggleFolderPaused,
} from './auto-actions';
import {
  exclusionCount,
  exclusionGroups,
  exclusionReasonLabel,
  folderSubtitle,
  policyHint,
  policyLabel,
} from './auto-format';

export interface AutoUiDeps {
  app: App;
  dataManager: ReviewDataManager;
}

/** 展开状态放模块级：重画（改设置 / 配置广播）不把用户正看着的详情收回去 */
const openFolders = new Set<string>();
const openExGroups = new Set<string>();
let exOpen = false;

const painters = new WeakMap<HTMLElement, () => void>();
const live = new Set<HTMLElement>();
let wired = false;

/** 进设置页时挂一次配置广播；每块自己重画，块被移除后自动从集合里清掉 */
function ensureWired(): void {
  if (wired) return;
  wired = true;
  onDomainEvent(AUTO_CHANGED, () => {
    for (const root of [...live]) {
      if (!root.isConnected) {
        live.delete(root);
        painters.delete(root);
        continue;
      }
      painters.get(root)?.();
    }
  });
}

function btn(label: string, cls = ''): HTMLButtonElement {
  const b = createEl('button', { cls: `bzrv-auto-btn${cls ? ` ${cls}` : ''}`, text: label });
  b.type = 'button';
  return b;
}

/** 所有按钮回调都走这里：落盘失败给一条人话，不让 Promise 悬空 */
function run(p: Promise<unknown>): void {
  void p.catch((e) => notifySaveError(e, t('settings.auto.saveFailed')));
}

function title(text: string): HTMLElement {
  return createSpan({ cls: 'bzrv-auto-title', text });
}

/** 目录行左侧图标（找不到时换一个，别只靠颜色） */
function folderIcon(kind: 'ok' | 'paused' | 'missing'): HTMLElement {
  const box = createSpan({ cls: 'bzrv-auto-fico' });
  setIcon(box, kind === 'missing' ? 'folder-x' : kind === 'paused' ? 'folder-pause' : 'folder');
  return box;
}

function chevron(): HTMLElement {
  const box = createSpan({ cls: 'bzrv-auto-chev' });
  setIcon(box, 'chevron-down');
  return box;
}

/** 分段按钮组：label + aria-pressed；点击交给回调 */
function segs<T extends string>(
  values: readonly T[],
  active: T,
  labelOf: (v: T) => string,
  onPick: (v: T) => void,
  cls = '',
): HTMLElement {
  const box = createDiv({ cls: `bzrv-auto-segs${cls ? ` ${cls}` : ''}` });
  for (const v of values) {
    const b = createEl('button', {
      cls: `bzrv-auto-seg${v === active ? ' is-on' : ''}`,
      text: labelOf(v),
      attr: { 'aria-pressed': String(v === active) },
    });
    b.type = 'button';
    b.addEventListener('click', () => onPick(v));
    box.appendChild(b);
  }
  return box;
}

const GLOBAL_POLICIES: readonly AutoPolicy[] = ['auto', 'ask', 'notify'];
const FOLDER_POLICIES: readonly AutoFolderPolicy[] = ['inherit', 'auto', 'ask', 'notify'];

/** 入口：设置页 custom 行调用 */
export function renderAutoBlock(root: HTMLElement, deps: AutoUiDeps): void {
  ensureWired();
  live.add(root);
  const paint = (): void => paintBlock(root, deps);
  painters.set(root, paint);
  paint();
}

let paintSeq = 0;

function paintBlock(root: HTMLElement, deps: AutoUiDeps): void {
  const gen = ++paintSeq;
  const cfg = currentAutoConfig();
  /* 先按「不知道已加入多少」画一版，读完 review.json 再补数字与清单。
     设置页打开是低频动作，多一次整块重画换来同步代码，值。 */
  build(root, deps, cfg, new Map(), gen);
  void deps.dataManager
    .loadItems()
    .then((items) => {
      if (gen !== paintSeq || !root.isConnected) return;
      build(root, deps, cfg, groupItems(cfg, items), gen);
    })
    .catch(() => {
      /* 读不到就不显示篇数，不影响改设置 */
    });
}

/** 目录详情里一行「已加入的笔记」：按笔记去重（同篇多个选段只算一篇） */
interface AddedNote {
  path: string;
  name: string;
}

function groupItems(cfg: AutoConfig, items: readonly ReviewItem[]): Map<string, AddedNote[]> {
  const map = new Map<string, AddedNote[]>();
  for (const item of items) {
    const path = notePathOfItem(item);
    if (!path) continue;
    const folder = folderOfPath(cfg, path);
    if (!folder) continue;
    const list = map.get(folder.id) ?? [];
    if (list.some((n) => n.path === path)) continue;
    const name = path.split('/').pop() ?? path;
    list.push({ path, name: name.replace(/\.md$/i, '') });
    map.set(folder.id, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return map;
}

function build(
  root: HTMLElement,
  deps: AutoUiDeps,
  cfg: AutoConfig,
  added: Map<string, AddedNote[]>,
  gen: number,
): void {
  root.replaceChildren();
  const wrap = createDiv({ cls: 'bzrv-auto' });
  wrap.appendChild(buildScope(deps, cfg, added));
  wrap.appendChild(buildPolicy(cfg));
  wrap.appendChild(buildExceptions(cfg));
  root.appendChild(wrap);
  /* 通知设置页外层刷新组头摘要（组头不在本块里） */
  if (gen === paintSeq) {
    root.dispatchEvent(new CustomEvent('bz-review:auto-changed', { bubbles: true }));
  }
}

/* ── 一、监控范围 ─────────────────────────────────────────── */

function buildScope(deps: AutoUiDeps, cfg: AutoConfig, added: Map<string, AddedNote[]>): HTMLElement {
  const sec = createEl('section', { cls: 'bzrv-auto-sec' });
  const head = createDiv({ cls: 'bzrv-auto-sechead' });
  head.appendChild(title(t('settings.auto.scope')));
  const { total } = autoCounter(cfg);
  if (total > 0) head.appendChild(createSpan({ cls: 'bzrv-auto-count', text: t('settings.auto.count', { n: total }) }));
  sec.appendChild(head);
  sec.appendChild(createEl('p', { cls: 'bzrv-auto-sub', text: t('settings.auto.scopeHint') }));

  if (cfg.folders.length === 0) {
    const empty = createDiv({ cls: 'bzrv-auto-empty' });
    empty.appendChild(createEl('p', { cls: 'bzrv-auto-emptytx', text: t('settings.auto.empty') }));
    const add = btn(t('settings.auto.emptyBtn'), ' is-primary');
    add.addEventListener('click', () => run(pickAndAdd(deps)));
    empty.appendChild(add);
    sec.appendChild(empty);
    return sec;
  }

  const list = createDiv({ cls: 'bzrv-auto-folders' });
  for (const folder of cfg.folders) list.appendChild(folderRow(deps, cfg, folder, added.get(folder.id) ?? []));
  sec.appendChild(list);

  const foot = createDiv({ cls: 'bzrv-auto-foot' });
  const add = btn(t('settings.auto.add'), ' is-quiet');
  setIcon(add.createSpan({ cls: 'bzrv-auto-btnico' }), 'plus');
  add.addEventListener('click', () => run(pickAndAdd(deps)));
  foot.appendChild(add);
  sec.appendChild(foot);
  return sec;
}

async function pickAndAdd(deps: AutoUiDeps): Promise<void> {
  const picked = await pickFolderNative(deps.app, { title: t('settings.auto.pickerTitle'), mode: 'single' });
  const path = picked[0];
  if (path === undefined) return;
  await addWatchedFolder(deps.app, deps.dataManager, path);
}

function folderRow(
  deps: AutoUiDeps,
  cfg: AutoConfig,
  folder: AutoFolder,
  items: readonly AddedNote[],
): HTMLElement {
  const missing = deps.app.vault.getAbstractFileByPath(folder.path) === null;
  const open = openFolders.has(folder.id);
  const row = createDiv({
    cls: `bzrv-auto-folder${open ? ' is-open' : ''}${folder.paused ? ' is-paused' : ''}${missing ? ' is-missing' : ''}`,
  });

  const head = createEl('button', {
    cls: 'bzrv-auto-frow',
    attr: { 'aria-expanded': String(open) },
  });
  head.type = 'button';
  head.appendChild(folderIcon(missing ? 'missing' : folder.paused ? 'paused' : 'ok'));
  const main = createSpan({ cls: 'bzrv-auto-fmain' });
  main.appendChild(createSpan({ cls: 'bzrv-auto-fname', text: folderBaseName(folder.path) || folder.path }));
  main.appendChild(
    createSpan({
      cls: 'bzrv-auto-fsub',
      text: missing ? t('settings.auto.missingHint') : folderSubtitle(folder, items.length),
    }),
  );
  head.appendChild(main);
  if (missing) head.appendChild(createSpan({ cls: 'bzrv-auto-badge is-warn', text: t('settings.auto.missing') }));
  else if (folder.paused) head.appendChild(createSpan({ cls: 'bzrv-auto-badge', text: t('settings.auto.paused') }));
  head.appendChild(chevron());
  head.addEventListener('click', () => {
    const next = !openFolders.has(folder.id);
    if (next) openFolders.add(folder.id);
    else openFolders.delete(folder.id);
    row.classList.toggle('is-open', next);
    head.setAttribute('aria-expanded', String(next));
  });
  row.appendChild(head);

  const body = createDiv({ cls: 'bzrv-auto-fbody' });
  if (missing) {
    body.appendChild(createEl('p', { cls: 'bzrv-auto-sub', text: t('settings.auto.missingBody') }));
    const acts = createDiv({ cls: 'bzrv-auto-acts' });
    const relocate = btn(t('settings.auto.relocate'));
    relocate.addEventListener('click', () => run(relocateFolderAction(deps.app, deps.dataManager, folder.id)));
    acts.appendChild(relocate);
    const rm = btn(t('settings.auto.remove'), ' is-danger');
    rm.addEventListener('click', () => run(removeWatchedFolderAction(deps.dataManager, folder.id)));
    acts.appendChild(rm);
    body.appendChild(acts);
    row.appendChild(body);
    return row;
  }

  body.appendChild(kv(t('settings.auto.folderPath'), folder.path));
  const policyRow = createDiv({ cls: 'bzrv-auto-line is-stack' });
  policyRow.appendChild(createSpan({ cls: 'bzrv-auto-k', text: t('settings.auto.folderPolicy') }));
  policyRow.appendChild(
    segs(
      FOLDER_POLICIES,
      folder.policy,
      (p) => policyLabel(p),
      (p) => run(setFolderPolicy(folder.id, p)),
      ' is-small',
    ),
  );
  body.appendChild(policyRow);
  body.appendChild(
    createEl('p', {
      cls: 'bzrv-auto-sub',
      text: t('settings.auto.policyNow', {
        policy: policyLabel(effectivePolicy(cfg, folder)),
        inherit: folder.policy === 'inherit' ? t('settings.auto.policyInheritNote') : '',
      }),
    }),
  );

  const acts = createDiv({ cls: 'bzrv-auto-acts' });
  const intake = btn(t('settings.auto.intake'));
  intake.addEventListener('click', () => run(openIntakeForFolder(deps.app, deps.dataManager, folder.id)));
  acts.appendChild(intake);
  const pause = btn(t(folder.paused ? 'settings.auto.resume' : 'settings.auto.pause'));
  pause.addEventListener('click', () => run(toggleFolderPaused(folder.id)));
  acts.appendChild(pause);
  const rm = btn(t('settings.auto.remove'), ' is-danger');
  rm.addEventListener('click', () => run(removeWatchedFolderAction(deps.dataManager, folder.id)));
  acts.appendChild(rm);
  body.appendChild(acts);

  const addedBox = createDiv({ cls: 'bzrv-auto-added' });
  addedBox.appendChild(createSpan({ cls: 'bzrv-auto-k', text: t('settings.auto.addedList') }));
  if (!items.length) {
    addedBox.appendChild(createEl('p', { cls: 'bzrv-auto-sub', text: t('settings.auto.addedNone') }));
  } else {
    const ul = createDiv({ cls: 'bzrv-auto-addedlist' });
    for (const item of items.slice(0, 8)) {
      const a = createEl('button', { cls: 'bzrv-auto-addedrow', text: item.name });
      a.type = 'button';
      a.addEventListener('click', () => void deps.app.workspace.openLinkText(item.path, '', false));
      ul.appendChild(a);
    }
    addedBox.appendChild(ul);
    if (items.length > 8) {
      addedBox.appendChild(createEl('p', { cls: 'bzrv-auto-sub', text: t('settings.auto.addedMore', { n: items.length - 8 }) }));
    }
  }
  body.appendChild(addedBox);

  row.appendChild(body);
  return row;
}

function kv(k: string, v: string): HTMLElement {
  const line = createDiv({ cls: 'bzrv-auto-line' });
  line.appendChild(createSpan({ cls: 'bzrv-auto-k', text: k }));
  line.appendChild(createSpan({ cls: 'bzrv-auto-v', text: v }));
  return line;
}

/* ── 二、新笔记怎么办 ─────────────────────────────────────── */

function buildPolicy(cfg: AutoConfig): HTMLElement {
  const sec = createEl('section', { cls: 'bzrv-auto-sec' });
  const head = createDiv({ cls: 'bzrv-auto-sechead' });
  head.appendChild(title(t('settings.auto.policyLabel')));
  sec.appendChild(head);
  sec.appendChild(segs(GLOBAL_POLICIES, cfg.policy, (p) => policyLabel(p), (p) => run(setGlobalPolicy(p))));
  const hint = createEl('p', { cls: 'bzrv-auto-sub', text: policyHint(cfg.policy) });
  sec.appendChild(hint);
  return sec;
}

/* ── 三、例外清单 ─────────────────────────────────────────── */

function buildExceptions(cfg: AutoConfig): HTMLElement {
  const sec = createEl('section', { cls: 'bzrv-auto-sec' });
  const groups = exclusionGroups(cfg);
  const total = exclusionCount(cfg);
  const head = createEl('button', {
    cls: `bzrv-auto-exhead${exOpen ? ' is-open' : ''}`,
    attr: { 'aria-expanded': String(exOpen) },
  });
  head.type = 'button';
  const left = createSpan({ cls: 'bzrv-auto-extitle' });
  left.appendChild(title(t('settings.auto.ex')));
  left.appendChild(createSpan({ cls: 'bzrv-auto-count', text: t('settings.auto.exCount', { n: total }) }));
  head.appendChild(left);
  head.appendChild(chevron());
  head.addEventListener('click', () => {
    exOpen = !exOpen;
    sec.classList.toggle('is-open', exOpen);
    head.setAttribute('aria-expanded', String(exOpen));
  });
  sec.classList.toggle('is-open', exOpen);
  sec.appendChild(head);
  sec.appendChild(
    createEl('p', { cls: 'bzrv-auto-sub', text: total ? t('settings.auto.exHint') : t('settings.auto.exEmpty') }),
  );

  const body = createDiv({ cls: 'bzrv-auto-exbody' });
  for (const g of groups) {
    const box = createDiv({ cls: `bzrv-auto-exgroup${openExGroups.has(g.key) ? ' is-open' : ''}` });
    const gh = createEl('button', {
      cls: 'bzrv-auto-exghead',
      attr: { 'aria-expanded': String(openExGroups.has(g.key)) },
    });
    gh.type = 'button';
    const gl = createSpan({ cls: 'bzrv-auto-exgleft' });
    gl.appendChild(createSpan({ cls: 'bzrv-auto-exgname', text: g.title }));
    gl.appendChild(createSpan({ cls: 'bzrv-auto-count', text: t('settings.auto.exCount', { n: g.items.length }) }));
    gh.appendChild(gl);
    gh.appendChild(chevron());
    gh.addEventListener('click', () => {
      if (openExGroups.has(g.key)) openExGroups.delete(g.key);
      else openExGroups.add(g.key);
      box.classList.toggle('is-open');
      gh.setAttribute('aria-expanded', String(openExGroups.has(g.key)));
    });
    box.appendChild(gh);
    if (g.path) box.appendChild(createEl('p', { cls: 'bzrv-auto-exgpath', text: g.path }));
    const list = createDiv({ cls: 'bzrv-auto-exlist' });
    for (const ex of g.items) {
      const rowEl = createDiv({ cls: 'bzrv-auto-exrow' });
      const texts = createSpan({ cls: 'bzrv-auto-exmain' });
      texts.appendChild(createSpan({ cls: 'bzrv-auto-exname', text: ex.path.split('/').pop() || ex.path }));
      texts.appendChild(
        createSpan({ cls: 'bzrv-auto-exmeta', text: `${ex.path} · ${exclusionReasonLabel(ex.reason)}` }),
      );
      rowEl.appendChild(texts);
      const back = btn(t('settings.auto.exRestore'), ' is-quiet');
      back.addEventListener('click', () => run(restoreExclusion(ex.path)));
      rowEl.appendChild(back);
      list.appendChild(rowEl);
    }
    box.appendChild(list);
    if (g.orphan) {
      box.appendChild(createEl('p', { cls: 'bzrv-auto-sub', text: t('settings.auto.exOrphanHint') }));
      const clear = btn(t('settings.auto.exClearOrphan'), ' is-quiet');
      clear.addEventListener('click', () => run(clearOrphanExclusions()));
      box.appendChild(clear);
    }
    body.appendChild(box);
  }
  sec.appendChild(body);
  return sec;
}


