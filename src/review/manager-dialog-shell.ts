/**
 * 管理页增强弹窗的壳（原型 s4–s10）。
 *
 * 几何 / 关闭路径 / 焦点已收口到 core/ui/sheet.ts 的共用抽屉壳：
 * 桌面居中弹窗，≤768px 自动变贴底抽屉（86vh 限高 / 抓手 / 安全区 / 键盘避让）。
 * 这一层只填「标题 + 可滚动主体 + 底部按钮」的内容。
 * 样式全部收在 `.bzrv-mgd-*` 前缀下，不碰宿主主题的通用类。
 */
import { mountIcons } from '../core/ui';
import { isMobileEnv } from '../core/mobile';
import { setMarkup } from '../core/ui/markup';
import { openSheet } from '../core/ui/sheet';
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
  /** 点遮罩前拦截（脏表单抖一下不关）；返回 false 表示不关 */
  onMaskDismiss?: () => boolean | void;
  onClose?: () => void;
}): RichDialogHandle {
  const variant = opts.variant ? ` is-${opts.variant}` : '';
  const size = opts.size && opts.size !== 'default' ? ` is-${opts.size}` : '';

  const sheet = openSheet({
    className: `bzrv-mgd-dlg${size}${variant}`,
    bodyClass: 'bzrv-mgd-body',
    headClass: 'bzrv-mgd-head',
    footerClass: 'bzrv-mgd-foot',
    closable: true,
    escLayer: 'bzrv-mgd-dialog',
    exclusiveSelector: '[data-mgd-overlay]',
    maskData: { mgdOverlay: '1' },
    onMaskDismiss: opts.onMaskDismiss,
    // 打开后由本函数接管聚焦：手机端跳过输入框，避免一开弹窗就弹软键盘
    autofocus: false,
    onClose: opts.onClose,
    build: (h) => {
      setMarkup(h.head!, `
        <div class="bzrv-mgd-kick">${esc(opts.kicker)}</div>
        <h3 class="bzrv-mgd-title" data-mgd-title>${esc(opts.title)}</h3>
        ${opts.sub ? `<p class="bzrv-mgd-sub">${opts.subIcon ? iconSpan(opts.subIcon) : ''}<span>${esc(opts.sub)}</span></p>` : ''}
        <button class="bzrv-mgd-x" type="button" data-mgd-close><span class="bzrv-sr-only">${esc(t('common.close'))}</span>${opts.closeIcon ? iconSpan('x') : '<span aria-hidden="true">×</span>'}</button>
      `);
      setMarkup(h.body, opts.bodyHtml);
      setMarkup(h.footer!, `
        <span class="bzrv-mgd-hint" data-mgd-hint>${esc(opts.hint ?? '')}</span>
        <span class="bzrv-mgd-sp"></span>
      `);
    },
  });

  const title = sheet.head!.querySelector<HTMLElement>('[data-mgd-title]')!;
  const body = sheet.body;
  const footer = sheet.footer!;
  const hint = footer.querySelector<HTMLElement>('[data-mgd-hint]')!;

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

  mountIcons(sheet.mask);
  sheet.head!.querySelector<HTMLElement>('[data-mgd-close]')?.addEventListener('click', () => sheet.requestClose());

  window.setTimeout(() => {
    if (opts.autoFocus === false) return;
    const input = body.querySelector<HTMLElement>('textarea, input');
    const first =
      (input && !isMobileEnv() ? input : null) ??
      body.querySelector<HTMLElement>('button') ??
      footer.querySelector<HTMLElement>('.bzrv-mgd-btn:not([disabled])');
    first?.focus();
  }, 30);

  return {
    root: sheet.mask,
    body,
    footer,
    close: sheet.close,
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
