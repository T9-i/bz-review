/**
 * 自定义卡片模板的编辑弹窗（2026-11-20 / 2026-12-02 增强）。
 *
 * 受限字段模板：用户勾选正面/背面各显示哪些预定义字段，不开放手写 HTML/CSS——手写会
 * 引入注入面、手机排版不可控，还会冲垮插件的样式作用域。字段按预定义顺序渲染。
 *
 * 这一版把「勾选」和「复习时的实际卡面」并排：右侧实时用这张卡的真实内容预览，
 * 卡上没有值的字段当场置灰；两面都为空时挡住保存并指出是哪一面。
 */
import type { App } from 'obsidian';
import type { ReviewCard } from './data';
import { notice } from '../core/notice';
import { esc, iconSpan } from '../core/ui/str';
import { setMarkup } from '../core/ui/markup';
import { TEMPLATE_FIELDS, fieldValue, normalizeTemplate, type CardTemplate, type TemplateField } from './card-template';
import { cardModeLabel } from './card-mode-meta';
import { t } from '../i18n';
import { openRichDialog } from './manager-dialog-shell';

type Side = 'front' | 'back';

const PRESETS: ReadonlyArray<{ key: string; front: TemplateField[]; back: TemplateField[] }> = [
  { key: 'default', front: ['question'], back: ['text', 'comment'] },
  { key: 'minimal', front: ['question'], back: ['text'] },
  { key: 'source', front: ['question'], back: ['text', 'chapter', 'book'] },
  { key: 'text', front: ['text'], back: ['comment', 'chapter'] },
];

/** 字段名：界面文案走 i18n 的 ctpl.*，与模板渲染共用一份定义 */
function fieldLabel(key: TemplateField): string {
  return TEMPLATE_FIELDS.find((f) => f.key === key)?.label ?? key;
}

export function openTemplateEditor(
  app: App,
  card: ReviewCard,
  onSave: (tpl: CardTemplate | null) => void | Promise<void>,
): void {
  void app;
  const tpl = normalizeTemplate(card.template as Partial<CardTemplate>);
  const selected: Record<Side, Set<TemplateField>> = {
    front: new Set(tpl?.front ?? ['question']),
    back: new Set(tpl?.back ?? ['text', 'comment']),
  };
  let side: Side = 'front';

  const sideHtml = (s: Side): string => `
    <div class="bzrv-mgd-fcard">
      <h5>${s === 'front' ? t('template.front') : t('template.back')}<span>${s === 'front' ? t('mgd.tpl.frontSub') : t('mgd.tpl.backSub')}</span></h5>
      ${TEMPLATE_FIELDS.map((f) => {
        const has = !!fieldValue(card, f.key);
        return `<label class="bzrv-mgd-frow${has ? '' : ' is-off'}">
          <input type="checkbox" data-side="${s}" data-field="${f.key}"${selected[s].has(f.key) ? ' checked' : ''}${has ? '' : ' disabled'}>
          <span>${esc(fieldLabel(f.key))}</span>
          <span class="bzrv-mgd-why">${has ? '' : t('mgd.tpl.missing')}</span>
        </label>`;
      }).join('')}
    </div>`;

  const body = `
    <div class="bzrv-mgd-presets">
      ${PRESETS.map((p) => `<button class="bzrv-mgd-sg" type="button" data-preset="${p.key}">${esc(t(`mgd.tpl.preset.${p.key}` as never))}</button>`).join('')}
      <span class="bzrv-mgd-sp"></span>
      <span class="bzrv-mgd-hintline" data-mgd-tpl-count></span>
    </div>
    <div class="bzrv-mgd-tplwrap">
      <div class="bzrv-mgd-fgrid" data-mgd-fgrid>
        ${sideHtml('front')}
        ${sideHtml('back')}
      </div>
      <div class="bzrv-mgd-tprev">
        <div class="bzrv-mgd-h3"><span>${t('mgd.tpl.preview')}</span><span class="bzrv-mgd-sp"></span></div>
        <div class="bzrv-mgd-tabs">
          <button class="bzrv-mgd-tab is-on" type="button" data-tplpane="front">${t('drawer.front')}</button>
          <button class="bzrv-mgd-tab" type="button" data-tplpane="back">${t('drawer.back')}</button>
        </div>
        <div class="bzrv-mgd-tcard" data-mgd-tcard></div>
        ${`<div class="bzrv-mgd-hintline">${t('mgd.tpl.previewHint')}</div>`}
        <div class="bzrv-mgd-callout">${iconSpan('info')}<span>${t('mgd.tpl.rule')}</span></div>
      </div>
    </div>`;

  const dlg = openRichDialog({
    kicker: t('mgd.tpl.kick'),
    title: t('template.title'),
    sub: `${esc(String(card.displayTitle ?? card.qa?.q ?? card.text ?? '').slice(0, 40))} · ${cardModeLabel(card.mode ?? 'flashcard')} · ${t('mgd.tpl.subTail')}`,
    size: 'wide',
    bodyHtml: body,
    hint: t('mgd.tpl.hint'),
    actions: [
      { label: t('mgd.tpl.reset'), kind: 'ghost', onClick: () => applyPreset('default') },
      { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
      { label: t('mgd.tpl.save'), kind: 'primary', onClick: () => void save() },
    ],
  });

  function renderCount(): void {
    dlg.body.querySelector<HTMLElement>('[data-mgd-tpl-count]')!.textContent = t('mgd.tpl.count', {
      front: selected.front.size,
      back: selected.back.size,
    });
  }

  function fieldHtml(key: TemplateField): string {
    const value = fieldValue(card, key);
    if (!value) return '';
    switch (key) {
      case 'question':
        return `<div class="bzrv-mgd-qq">${esc(value)}</div>`;
      case 'text':
        return `<div class="bzrv-mgd-tx">${esc(value)}</div>`;
      case 'comment':
        return `<div class="bzrv-mgd-cm">${esc(value)}</div>`;
      case 'chapter':
      case 'book':
        return `<div class="bzrv-mgd-bk">${esc(value)}</div>`;
      case 'image':
        return `<div class="bzrv-mgd-im">${esc(value)}</div>`;
      case 'audio':
        return `<div class="bzrv-mgd-bk">${esc(value)}</div>`;
      default:
        return '';
    }
  }

  function renderPreview(): void {
    const fields = TEMPLATE_FIELDS.map((f) => f.key).filter((k) => selected[side].has(k) && !!fieldValue(card, k));
    const cardEl = dlg.body.querySelector<HTMLElement>('[data-mgd-tcard]')!;
    setMarkup(cardEl, fields.length
      ? `${fields.map(fieldHtml).join('')}<div class="bzrv-mgd-bk is-bottom">${t('mgd.tpl.cardFoot', { mode: cardModeLabel(card.mode ?? 'flashcard') })}</div>`
      : `<div class="bzrv-mgd-empty">${t('mgd.tpl.emptySide')}</div>`);
  }

  function refreshAll(): void {
    dlg.body.querySelectorAll<HTMLInputElement>('[data-side]').forEach((box) => {
      const s = (box.dataset.side as Side) ?? 'front';
      const key = box.dataset.field as TemplateField;
      box.checked = selected[s].has(key);
    });
    renderCount();
    renderPreview();
  }

  function applyPreset(key: string): void {
    const p = PRESETS.find((x) => x.key === key) ?? PRESETS[0];
    selected.front = new Set(p.front);
    selected.back = new Set(p.back);
    dlg.setHint(t('mgd.tpl.hint'));
    refreshAll();
  }

  dlg.body.querySelectorAll<HTMLElement>('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(String(btn.dataset.preset ?? 'default')));
  });
  dlg.body.querySelectorAll<HTMLInputElement>('[data-side]').forEach((box) => {
    box.addEventListener('change', () => {
      const s = (box.dataset.side as Side) ?? 'front';
      const key = box.dataset.field as TemplateField;
      if (box.checked) selected[s].add(key);
      else selected[s].delete(key);
      renderCount();
      renderPreview();
    });
  });
  dlg.body.querySelectorAll<HTMLElement>('[data-tplpane]').forEach((tab) => {
    tab.addEventListener('click', () => {
      side = (tab.dataset.tplpane as Side) ?? 'front';
      dlg.body.querySelectorAll<HTMLElement>('[data-tplpane]').forEach((x) => x.classList.toggle('is-on', x === tab));
      renderPreview();
    });
  });

  async function save(): Promise<void> {
    const frontOk = [...selected.front].some((k) => !!fieldValue(card, k));
    const backOk = [...selected.back].some((k) => !!fieldValue(card, k));
    if (!frontOk || !backOk) {
      dlg.setHint(t('template.errBoth'), 'warn');
      notice(t('template.errBoth'), 'warning');
      return;
    }
    const next = normalizeTemplate({ front: [...selected.front], back: [...selected.back] });
    await onSave(next);
    dlg.close();
  }

  refreshAll();
}
