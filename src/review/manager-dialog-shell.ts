/**
 * 管理页增强弹窗的壳（原型 s4–s10）。
 *
 * 这一层只管「遮罩 + 标题 + 可滚动主体 + 底部按钮」的几何与关闭路径：
 * 遮罩点击、右上角 ×、Esc 三处都能关；主体与底部由各弹窗自己填。
 * 样式全部收在 `.bzrv-mgd-*` 前缀下，不碰宿主主题的通用类。
 */
import { mountIcons } from '../core/ui';
import { setMarkup } from '../core/ui/markup';
import { markOwned } from '../core/scope';
import { topifyZ } from '../core/z-order';
import { escManager } from '../core/esc-manager';
import { esc, iconSpan } from '../core/ui/str';
import { t } from '../i18n';

export type RichDialogSize = 'narrow' | 'mid' | 'wide' | 'default';

export interface RichDialogAction {
  label: string;
  kind?: 'primary' | 'ghost' | 'danger' | 'plain';
  icon?: string;
  disabled?: boolean;
  /** 生成中：按钮里换成转圈，禁止重复点；不再显示图标 */
  loading?: boolean;
  onClick?: () => void;
}

export interface RichDialogHandle {
  root: HTMLElement;
  body: HTMLElement;
  footer: HTMLElement;
  close: () => void;
  setTitle: (text: string) => void;
  setHint: (text: string, tone?: 'normal' | 'warn') => void;
  setActions: (actions: readonly RichDialogAction[]) => void;
}

export type RichDialogVariant = 'regen' | 'deck';

export function openRichDialog(opts: {
  kicker: string;
  title: string;
  sub?: string;
  /** 副标题前的图标（deck 弹窗按原型用书页图标） */
  subIcon?: string;
  size?: RichDialogSize;
  /** 只影响外观：is-regen = 重新生成弹窗的精简版几何 */
  variant?: RichDialogVariant;
  /** 右上角用 lucide x 图标（regen 原型是线性叉，不是文字 ×） */
  closeIcon?: boolean;
  bodyHtml: string;
  hint?: string;
  actions: readonly RichDialogAction[];
  /** 移动端默认不自动聚焦输入框，避免一打开弹窗就弹出软键盘 */
  autoFocus?: boolean;
  onClose?: () => void;
}): RichDialogHandle {
  document.querySelector<HTMLElement>('[data-mgd-overlay]')?.remove();

  const overlay = createDiv();
  const variant = opts.variant ? ` is-${opts.variant}` : '';
  overlay.className = `bzrv-mgd-overlay${variant}`;
  overlay.dataset.mgdOverlay = '1';
  const size = opts.size && opts.size !== 'default' ? ` is-${opts.size}` : '';
  setMarkup(overlay, `
    <div class="bzrv-mgd-dlg${size}${variant}" role="dialog" aria-modal="true">
      <div class="bzrv-mgd-head">
        <div class="bzrv-mgd-kick">${esc(opts.kicker)}</div>
        <h3 class="bzrv-mgd-title" data-mgd-title>${esc(opts.title)}</h3>
        ${opts.sub ? `<p class="bzrv-mgd-sub">${opts.subIcon ? iconSpan(opts.subIcon) : ''}<span>${esc(opts.sub)}</span></p>` : ''}
        <button class="bzrv-mgd-x" type="button" data-mgd-close><span class="bzrv-sr-only">${esc(t('common.close'))}</span>${opts.closeIcon ? iconSpan('x') : '<span aria-hidden="true">×</span>'}</button>
      </div>
      <div class="bzrv-mgd-body">${opts.bodyHtml}</div>
      <div class="bzrv-mgd-foot">
        <span class="bzrv-mgd-hint" data-mgd-hint>${esc(opts.hint ?? '')}</span>
        <span class="bzrv-mgd-sp"></span>
      </div>
    </div>`);
  const dlg = overlay.querySelector<HTMLElement>('.bzrv-mgd-dlg')!;
  const title = overlay.querySelector<HTMLElement>('[data-mgd-title]')!;
  const body = overlay.querySelector<HTMLElement>('.bzrv-mgd-body')!;
  const footer = overlay.querySelector<HTMLElement>('.bzrv-mgd-foot')!;
  const hint = overlay.querySelector<HTMLElement>('[data-mgd-hint]')!;

  function setActions(actions: readonly RichDialogAction[]): void {
    footer.querySelectorAll('.bzrv-mgd-btn').forEach((el) => el.remove());
    for (const a of actions) {
      const btn = createEl('button');
      btn.type = 'button';
      btn.className = `bzrv-mgd-btn${a.kind && a.kind !== 'plain' ? ` is-${a.kind}` : ''}`;
      btn.disabled = !!a.disabled || !!a.loading;
      if (a.loading) {
        const spin = createSpan();
        spin.className = 'bzrv-mgd-spin';
        btn.appendChild(spin);
      } else if (a.icon) {
        const i = createEl('i');
        i.dataset.lucide = a.icon;
        btn.appendChild(i);
      }
      btn.appendChild(document.createTextNode(a.label));
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        a.onClick?.();
      });
      footer.appendChild(btn);
    }
    mountIcons(footer);
  }
  setActions(opts.actions);

  markOwned(overlay);
  document.body.appendChild(overlay);
  topifyZ(overlay);
  mountIcons(overlay);

  let closed = false;
  const escHandle = escManager.register('bzrv-mgd-dialog', {
    isVisible: () => overlay.isConnected,
    close: () => close(),
  });
  function close(): void {
    if (closed) return;
    closed = true;
    escHandle.unregister();
    overlay.remove();
    opts.onClose?.();
  }
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close();
  });
  dlg.addEventListener('pointerdown', (e) => e.stopPropagation());
  overlay.querySelector<HTMLElement>('[data-mgd-close]')?.addEventListener('click', close);
  window.setTimeout(() => {
    if (opts.autoFocus === false) return;
    const first =
      dlg.querySelector<HTMLElement>('textarea, input') ??
      dlg.querySelector<HTMLElement>('button:not(.bzrv-mgd-x)');
    first?.focus();
  }, 30);

  return {
    root: overlay,
    body,
    footer,
    close,
    setTitle: (text) => {
      title.textContent = text;
    },
    setActions,
    setHint: (text, tone) => {
      hint.textContent = text;
      hint.classList.toggle('is-warn', tone === 'warn');
    },
  };
}

/** 弹窗里的小工具：给按钮加选中态（同一组内单选） */
export function selectOne(root: ParentNode, selector: string, active: Element | null): void {
  root.querySelectorAll<HTMLElement>(selector).forEach((el) => {
    el.classList.toggle('is-on', el === active);
    el.setAttribute('aria-pressed', el === active ? 'true' : 'false');
  });
}
