/* ============================================================
 * bz · 复习方式选择卡（review/mode-picker.ts）
 *
 * 统一制卡界面（card-wizard）与「重新生成 AI 内容」共用这一套四张卡：
 * 全文回忆 / 抽认卡 / 做题 / 挖空。以前一边是列表弹窗、一边是卡片网格，
 * 同一个插件两种制卡界面——2026-11-21 用户拍板只留一套。
 *
 * 只有一处 DOM 结构，不碰 AI、不碰设置。
 * ============================================================ */
import { wizardModeMetaList, type WizardMode } from './card-wizard-model';
import { t } from '../i18n/strings';

export interface ModePickerOptions {
  /** 初始选中 */
  mode: WizardMode;
  /** 预计发给 AI 的字数（为 0 时不显示副行，全文回忆本来就不用 AI） */
  estimatedChars?: number;
  onChange?: (mode: WizardMode) => void;
}

export interface ModePickerView {
  root: HTMLElement;
  getMode(): WizardMode;
}

export function buildModePicker(opts: ModePickerOptions): ModePickerView {
  let mode: WizardMode = opts.mode;
  const chars = Math.max(0, Math.round(Number(opts.estimatedChars) || 0));
  const root = createDiv({ cls: 'bzrv-wiz-modes' });
  const cards = new Map<WizardMode, HTMLElement>();

  for (const meta of wizardModeMetaList()) {
    /* 用真按钮而不是 div：Tab 能走到、回车能选，读屏也知道这是可选项 */
    const card = root.createEl('button', { cls: 'bzrv-wiz-mode' });
    card.type = 'button';
    card.createSpan({ cls: 'bzrv-wiz-mode-name', text: meta.label });
    if (meta.value !== 'plain' && chars > 0) {
      card.createSpan({
        cls: 'bzrv-wiz-mode-sub',
        text: t('wiz.estimatedChars', { n: chars.toLocaleString('en-US') }),
      });
    }
    card.addEventListener('click', () => {
      if (mode === meta.value) return;
      mode = meta.value;
      paint();
      opts.onChange?.(mode);
    });
    cards.set(meta.value, card);
  }

  function paint(): void {
    for (const [value, el] of cards) el.classList.toggle('is-on', value === mode);
  }
  paint();

  return { root, getMode: () => mode };
}
