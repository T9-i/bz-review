/* ============================================================
 * bz · 「按来源更新」的新旧来源对比页（review/source-update-ui.ts）
 *
 * 改卡之前先让用户看清楚：左边是卡片当初记下的来源，右边是刚从笔记 /
 * 书内划线取回的最新内容。确认有改动才放行下一步；取消一个字节不动。
 *
 * 这里只负责对比与放行，真正的重出 / 写回由 review/ui.ts 接线。
 * ============================================================ */
import { uiModal } from '../core/ui/modal';
import { t } from '../i18n';

export interface SourceCompareOptions {
  oldText: string;
  newText: string;
  oldLabel: string;
  newLabel: string;
  /** 卡片现在实际考的内容（抽认卡问句 / 做题卡首题 / 挖空句），可选 */
  currentText?: string;
  changed: boolean;
  onNext: () => void;
}

/** 打开新旧来源对比页；确认后关闭并回调 */
export function openSourceCompare(opts: SourceCompareOptions): void {
  const body = createDiv({ cls: 'bzrv-srcupd' });
  body.createEl('p', { cls: 'bzrv-srcupd-lead', text: t('upd.compareLead') });

  const state = body.createDiv({ cls: 'bzrv-srcupd-state' });
  state.createSpan({
    cls: 'bzrv-srcupd-pill' + (opts.changed ? ' is-changed' : ''),
    text: t(opts.changed ? 'upd.changed' : 'upd.noChange'),
  });

  const grid = body.createDiv({ cls: 'bzrv-srcupd-grid' });
  const pane = (label: string, text: string, cls: string): void => {
    const box = grid.createDiv({ cls: `bzrv-srcupd-pane ${cls}` });
    box.createDiv({ cls: 'bzrv-srcupd-label', text: label });
    const pre = box.createDiv({ cls: 'bzrv-srcupd-text' });
    pre.setText(String(text ?? '').trim() || '—');
  };
  pane(opts.oldLabel, opts.oldText, 'is-old');
  pane(opts.newLabel, opts.newText, 'is-new');

  if (String(opts.currentText ?? '').trim()) {
    const now = body.createDiv({ cls: 'bzrv-srcupd-current' });
    now.createDiv({ cls: 'bzrv-srcupd-label', text: t('upd.currentCard') });
    now.createDiv({ cls: 'bzrv-srcupd-current-text', text: String(opts.currentText).trim() });
  }

  const foot = body.createDiv({ cls: 'bzrv-srcupd-foot' });
  const cancel = foot.createEl('button', { cls: 'bzrv-srcupd-btn', text: t('common.cancel') });
  cancel.type = 'button';
  const next = foot.createEl('button', { cls: 'bzrv-srcupd-btn is-primary', text: t('upd.next') });
  next.type = 'button';
  next.disabled = !opts.changed;

  const modal = uiModal({
    content: body,
    head: true,
    title: t('upd.title'),
    size: 'lg',
    className: 'bzrv-srcupd-modal',
  });
  cancel.addEventListener('click', () => modal.close());
  next.addEventListener('click', () => {
    if (!opts.changed) return;
    modal.close();
    opts.onNext();
  });
  if (opts.changed) window.setTimeout(() => next.focus(), 0);
}
