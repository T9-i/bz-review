/**
 * 记忆分析 · 装配（覆盖复习面板的一层，十六幕长片）
 *
 * 形态与影院观影分析 / 剪藏读报特刊同构（ADR-0175 口径）：层框 = 复习面板矩形
 * （resize 跟随）、点框外/ESC 关、移动端给关闭钮；内容是复习域自己的「守火」语言
 * （analysis/ 四件套）。降级（参照 press 口径）：
 *  - 无动画宿主（jsdom/老壳）或全库无条目 → 落回经典统计弹层 showStatsModal；
 *  - 打开链路任何异常 → 同样落回经典统计弹层，分析层绝不挡住统计主路径。
 */
import type { App } from 'obsidian';
import { topifyZ } from '../../core/z-order';
import { escManager } from '../../core/esc-manager';
import { fitRotatedBox } from '../../core/landscape';
import { ensureReview, dataManager } from '../index';
import { reviewApp } from '../app';
import type { RaData } from './data';
import { deriveAnalysis } from './data';
import { analysisHtml, analysisFixedHtml } from './view';
import { bindAnalysis, type RaHandle } from './engine';

import { markOwned } from '../../core/scope';
import { t } from '../../i18n';
let raOvl: HTMLElement | null = null;
let raHandle: RaHandle | null = null;
let raEsc: { unregister(): void } | null = null;
let raSync: (() => void) | null = null;
let raRo: ResizeObserver | null = null;

/** 兜底几何的字面量提成常量（obsidianmd 禁 element.style.X = '字面量'，变量赋值放行） */
const RA_FALLBACK_LEFT = '16px';
const RA_FALLBACK_TOP = '16px';
const RA_FALLBACK_WIDTH = 'calc(100vw - 32px)';
const RA_FALLBACK_HEIGHT = 'calc(100vh - 32px)';
const RA_FALLBACK_FONT = '16px';

/** 移动端判定（关闭钮显隐与软横屏转置同口径）：视口窄即按移动算（原型移动 iframe 也命中） */
const isNarrow = (): boolean => {
  try { return window.matchMedia('(max-width: 768px)').matches; } catch { return false; }
};

/** 层框 = 复习面板矩形（同 ADR-0175 几何口径）；几何与软横屏转置单源 core/landscape
 *  （移动竖屏横屏呈现，影院观影分析同款）。面板没几何时给视口内边距兜底（兜底态不转）。 */
function fitRaBox(box: HTMLElement, panel: HTMLElement | null): void {
  const fit = fitRotatedBox(box, panel, isNarrow());
  if (!fit || !panel) {
    box.style.left = RA_FALLBACK_LEFT;
    box.style.top = RA_FALLBACK_TOP;
    box.style.width = RA_FALLBACK_WIDTH;
    box.style.height = RA_FALLBACK_HEIGHT;
    box.style.fontSize = RA_FALLBACK_FONT;
    return;
  }
  const base = Math.max(12, Math.min(19, 12 * Math.min(fit.w / 900, fit.h / 620)));
  box.style.fontSize = `${base.toFixed(2)}px`;
  box.style.borderRadius = getComputedStyle(panel).borderTopLeftRadius || '';
}

/**
 * 打开记忆分析（幂等：已开则不叠层，晃一下提示还在）。
 * R 口径与调度同源：读拟合权重 reviewApp.currentW()（取不到回退默认——deriveAnalysis 自兜底）。
 */
export async function openReviewAnalysis(app: App): Promise<void> {
  const noStage = typeof requestAnimationFrame !== 'function'
    || typeof HTMLElement === 'undefined'
    || typeof HTMLElement.prototype.animate !== 'function';
  if (raOvl?.isConnected) {
    const box = raOvl.querySelector<HTMLElement>('.bzrv-ra-box');
    if (box) { box.classList.remove('is-nudge'); void box.offsetWidth; box.classList.add('is-nudge'); }
    return;
  }
  // 数据装配失败/无账可演 → 经典统计弹层（自带人话空态）
  let data: RaData;
  try {
    ensureReview(app);
    const dm = dataManager;
    if (!dm || noStage) throw new Error('no-stage');
    const items = await dm.loadItems();
    if (!items.length) throw new Error('empty');
    let w: number[] | undefined;
    try { w = reviewApp.currentW(); } catch { w = undefined; }
    data = deriveAnalysis(items, { w });
  } catch {
    const { openReviewReport } = await import('../index');
    await openReviewReport(app);
    return;
  }

  const panel = document.querySelector<HTMLElement>('#bzrv-popup');
  const ovl = createDiv();
  ovl.className = 'bzrv-ra';
  /* S1：数据点说明放模块底部固定条（.ra-hintbar），不进悬停气泡——触屏没有 hover，
     键盘用户也读不到。初始文案非空（D 组按 :empty 兜底隐藏）。 */
  const markup = `
    <div class="bzrv-ra-box">
      ${analysisFixedHtml()}
      <div class="ra-hintbar" data-r="hintbar" aria-live="polite">${t('an.hintBarTip')}</div>
      <div class="bzrv-ra-scroll">${analysisHtml(data)}</div>
    </div>`;
  const parsed = new DOMParser().parseFromString(markup, 'text/html');
  ovl.replaceChildren(...Array.from(parsed.body.childNodes, (n) => document.importNode(n, true)));
  // 移动端面板满屏没有遮罩可点，关闭钮即出口（桌面点框外/ESC）。
  // 挂到层框**外面**：跟着软横屏转 90° 的话会跑到右下角、压进底部手势区
  //（实测 rect 346,800，底边 834，手势区从 810 起）。
  if (isNarrow()) {
    const close = createEl('button');
    close.type = 'button';
    close.className = 'bzrv-ra-close';
    close.setAttribute('data-ra-close', '');
    close.textContent = '✕';
    close.appendChild(Object.assign(createSpan(), { className: 'bzrv-sr-only', textContent: t('common.close') }));
    ovl.appendChild(close);
  }
  markOwned(ovl);
  document.body.appendChild(ovl);
  topifyZ(ovl); // 显示即发号（ADR-0067）：叠在复习面板之上，关掉即销号
  raOvl = ovl;
  /* S1：数据点说明交互——点击或键盘 Enter/Space 时把该点 data-hint 文本写进底部 .ra-hintbar。
     数据点原本是纯展示元素，这里统一补 tabindex/role 让键盘可达（与仓库 .top-row 同形制）；
     Space 要拦在引擎的「空格翻幕」之前（STOP propagation），否则点开说明会顺带翻幕。 */
  const hintbar = ovl.querySelector<HTMLElement>('.ra-hintbar');
  const hintOf = (target: EventTarget | null): string | null => {
    const el = (target as HTMLElement | null)?.closest<HTMLElement>('[data-hint]');
    if (!el || !ovl.contains(el)) return null;
    return el.getAttribute('data-hint') || null;
  };
  const showHint = (text: string | null): void => {
    if (hintbar && text) hintbar.textContent = text;
  };
  ovl.querySelectorAll<HTMLElement>('[data-hint]').forEach((el) => {
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
  });
  ovl.addEventListener('click', (e) => showHint(hintOf(e.target)));
  ovl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    const text = hintOf(e.target);
    if (!text) return;
    e.preventDefault();
    e.stopPropagation();
    showHint(text);
  });
  const box = ovl.querySelector<HTMLElement>('.bzrv-ra-box');
  if (box) {
    /* 软横屏（移动竖屏整页转 90°）是刻意的影院式设计，但页面上没有任何说明：
       用户第一眼看到一屏横躺的点阵图，既不知道为什么，也不知道怎么退。
       在层框**外面**挂一条提示——放里面会跟着一起转，等于没提示。 */
    const syncRotHint = (): void => {
      const rot = box.classList.contains('is-rot90');
      let hint = ovl.querySelector<HTMLElement>('.bzrv-ra-hint');
      if (!rot) {
        hint?.remove();
        return;
      }
      if (!hint) {
        hint = createDiv();
        hint.className = 'bzrv-ra-hint';
        hint.textContent = t('an.rotHint');
        ovl.appendChild(hint);
      }
    };
    fitRaBox(box, panel);
    syncRotHint();
    raSync = () => {
      fitRaBox(box, panel);
      syncRotHint();
    };
    window.addEventListener('resize', raSync);
    if (typeof ResizeObserver === 'function' && panel) {
      raRo = new ResizeObserver(raSync);
      raRo.observe(panel);
    }
  }
  ovl.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-ra-close]')) { closeReviewAnalysis(); return; }
    // 提示条在层框外，但点它不该关层（用户只是想看清那句话）
    if (t.closest('.bzrv-ra-hint')) return;
    if (!t.closest('.bzrv-ra-box')) closeReviewAnalysis(); // 点框外 = 遮罩
  });
  raEsc = escManager.register('bz-review-analysis', {
    isVisible: () => !!raOvl?.isConnected,
    close: closeReviewAnalysis,
  });
  raHandle = bindAnalysis(ovl, data);
}

/** 关闭：引擎先停（rAF/监听/观察者自灭），再摘层与几何跟随。幂等。 */
export function closeReviewAnalysis(): void {
  raHandle?.stop();
  raHandle = null;
  if (raEsc) {
    try { raEsc.unregister(); } catch { /* 幂等 */ }
    raEsc = null;
  }
  if (raSync) { window.removeEventListener('resize', raSync); raSync = null; }
  raRo?.disconnect();
  raRo = null;
  raOvl?.remove();
  raOvl = null;
}

/** 域卸载（review unload 链）：同关闭，另保证 ESC 句柄必摘 */
export function unloadReviewAnalysis(): void {
  closeReviewAnalysis();
}
