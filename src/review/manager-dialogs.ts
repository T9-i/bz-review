/**
 * 管理页 s4–s10 的增强弹窗（重新生成 / 反向卡 / 牌组标签 / 埋藏 / 恢复 / 手动排期）。
 *
 * 每个弹窗都按原型的信息层级排：先把「这次要发生什么」摆出来，再给可逆的确认，
 * 最后才写盘。纯视觉部分只消费 `.bzrv-mgd-*` 自己的类，不往宿主主题里塞样式。
 */
import type { ReviewItem } from './data';
import { notice } from '../core/notice';
import { mountIcons } from '../core/ui';
import { esc, escAttr, iconSpan } from '../core/ui/str';
import { t } from '../i18n';
import { cardModeLabel, cardModeMetaList } from './card-mode-meta';
import { isBuried } from './card-manager';
import { deckOf, tagsOf } from './deck';
import {
  buildDeckTagModel,
  deckTagDirty,
  normalizeDeckName,
  offerSourceDeck,
  otherCountOf,
  targetDeckOf,
} from './deck-tag-model';
import { quotaInfo } from '../data/entitlement';
import { planCounts } from './data';
import { openRichDialog, selectOne } from './manager-dialog-shell';
import { setMarkup } from '../core/ui/markup';

const DAY = 86400000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 8, 0, 0, 0);
}

function cnDay(d: Date | number | string | null | undefined): string {
  const ms = d instanceof Date ? d.getTime() : typeof d === 'number' ? d : new Date(String(d ?? '')).getTime();
  if (!Number.isFinite(ms)) return '—';
  const x = new Date(ms);
  return `${x.getMonth() + 1}月${x.getDate()}日`;
}

function cnDayTime(d: Date | number | string | null | undefined): string {
  const ms = d instanceof Date ? d.getTime() : typeof d === 'number' ? d : new Date(String(d ?? '')).getTime();
  if (!Number.isFinite(ms)) return '—';
  const x = new Date(ms);
  return `${x.getMonth() + 1}月${x.getDate()}日 ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`;
}

function addDays(base: Date, n: number, hour = 8): Date {
  const d = new Date(base.getTime() + n * DAY);
  d.setHours(hour, 0, 0, 0);
  return d;
}

function dueInfo(it: ReviewItem): { text: string; date: string; tone: 'danger' | 'normal'; overdue: number } {
  if (it.suspended) return { text: t('mgr.suspended'), date: '', tone: 'normal', overdue: 0 };
  if (isBuried(it)) return { text: t('mgr.buriedUntil', { date: cnDay(it.buriedUntil) }), date: cnDay(it.buriedUntil), tone: 'normal', overdue: 0 };
  if (it.completed || it.isCompleted) return { text: t('due.done'), date: '', tone: 'normal', overdue: 0 };
  if (!it.nextReviewDate) return { text: t('due.pending'), date: '', tone: 'normal', overdue: 0 };
  const ms = new Date(it.nextReviewDate).getTime();
  if (!Number.isFinite(ms)) return { text: t('due.pending'), date: '', tone: 'normal', overdue: 0 };
  const diff = Math.round((startOfDay(ms) - startOfDay(Date.now())) / DAY);
  if (diff < 0) {
    return {
      text: `${t('mgr.overdueDays', { n: -diff })} · ${cnDay(ms)}`,
      date: cnDay(ms),
      tone: 'danger',
      overdue: -diff,
    };
  }
  if (diff === 0) return { text: `${t('mgr.dueToday')} · ${cnDay(ms)}`, date: cnDay(ms), tone: 'normal', overdue: 0 };
  if (diff === 1) return { text: `${t('mgr.dueTomorrow')} · ${cnDay(ms)}`, date: cnDay(ms), tone: 'normal', overdue: 0 };
  return { text: `${cnDay(ms)} · ${t('mgr.inDays', { n: diff })}`, date: cnDay(ms), tone: 'normal', overdue: 0 };
}

function itemWhere(it: ReviewItem): string {
  const book = String(it.card?.bookTitle ?? '').trim() || deckOf(it);
  const chapter = String(it.card?.chapterTitle ?? '').trim();
  return [book, chapter].filter(Boolean).join(' · ');
}

/** 弹窗副标题用书名号包住书名，和阅读器的上下文口径一致；笔记仍用路径归组。 */
function contextOf(it: ReviewItem): string {
  const book = String(it.card?.bookTitle ?? '').trim();
  if (!book) return itemWhere(it);
  const chapter = String(it.card?.chapterTitle ?? '').trim();
  return `《${book}》${chapter ? ` ${chapter}` : ''}`;
}

function itemMode(it: ReviewItem): string {
  return it.card ? cardModeLabel(it.card.mode ?? 'flashcard') : t('drawer.note');
}

function frontOf(it: ReviewItem): string {
  if (!it.card) return it.name;
  return (
    String(it.card.qa?.q ?? '').trim() ||
    String(it.card.frontHint ?? '').trim() ||
    String(it.card.text ?? '').trim() ||
    it.name
  );
}

function modeIcon(mode: string): string {
  switch (mode) {
    case 'cloze':
      return 'text';
    case 'context':
      return 'file-text';
    case 'quiz':
      return 'circle-check';
    default:
      return 'copy';
  }
}

/** 当前卡面：挖空句用空位占位，不再把整句答案重复一遍。
 *  宽度按答案字数落 2–6em 档；不写内联 style（硬约束：域内禁内联视觉）。 */
function clozeFaceHtml(text: string, blanks: readonly string[]): string {
  return esc(text).replace(/\{\{(\d+)\}\}/g, (_m, n) => {
    const answer = String(blanks[Number(n) - 1] ?? '');
    const len = Math.max(2, Math.min(6, Array.from(answer).length || 3));
    return `<span class="bzrv-mgd-rg-blank is-w${len}"></span>`;
  });
}

/** 候选卡里的挖空句：把 {{n}} 换成答案并标亮。 */
function clozeDraftHtml(text: string, blanks: readonly string[]): string {
  return esc(text).replace(/\{\{(\d+)\}\}/g, (_m, n) => {
    const answer = String(blanks[Number(n) - 1] ?? '');
    return `<mark class="bzrv-mgd-rg-mk">${esc(answer)}</mark>`;
  });
}

function hintLineHtml(text: string, cls = ''): string {
  return `<div class="bzrv-mgd-hintline${cls ? ` ${cls}` : ''}">${esc(text)}</div>`;
}

/* ================================================================== s4 */

export interface RegenCandidate {
  entry: unknown;
  draft: unknown;
  html: string;
  label: string;
}

export function openRegenerateDialog(opts: {
  item: ReviewItem;
  onCommitted: () => void | Promise<void>;
}): void {
  const it = opts.item;
  const card = it.card;
  if (!card) return;
  const current = card.mode ?? 'flashcard';
  const modeSeed = ['flashcard', 'cloze', 'context', 'quiz'].includes(current) ? current : 'flashcard';
  const manual = !!card.manual;
  const due = dueInfo(it);
  const modes = cardModeMetaList().filter((m) => ['flashcard', 'cloze', 'context', 'quiz'].includes(m.value));
  const modeCopy: Record<string, { label: string }> = {
    flashcard: { label: t('mgd.regen.mode.flashcard.label') },
    cloze: { label: t('mgd.regen.mode.cloze.label') },
    context: { label: t('mgd.regen.mode.context.label') },
    quiz: { label: t('mgd.regen.mode.quiz.label') },
  };
  const modeLabelOf = (value: import('./card-mode').CardMode): string => modeCopy[value]?.label ?? cardModeLabel(value);
  const modeCards = modes
    .map((m) => {
      const on = m.value === modeSeed;
      const isCurrent = m.value === current;
      return `
      <button class="bzrv-mgd-rg-mode${on ? ' is-on' : ''}${isCurrent ? ' is-current' : ''}" data-mgd-mode="${esc(m.value)}" type="button" aria-pressed="${on}">
        <span class="bzrv-mgd-rg-modeic">${iconSpan(modeIcon(m.value))}</span>
        <span class="bzrv-mgd-rg-modename">${esc(modeLabelOf(m.value))}</span>
        ${isCurrent ? `<span class="bzrv-mgd-rg-now">${t('mgd.regen.currentTag')}</span>` : ''}
        <span class="bzrv-mgd-rg-tick">${iconSpan('check')}</span>
      </button>`;
    })
    .join('');

  /* 当前卡面：挖空卡按 cloze.text 的空位渲染，其他方式只摆题面，不再重复答案。 */
  const cloze = card.mode === 'cloze' ? card.cloze : undefined;
  const blankCount = cloze?.blanks?.length ?? 0;
  const faceMeta = cloze
    ? `${modeLabelOf('cloze')} · ${t('mgd.regen.meta.blanks', { n: blankCount })}`
    : modeLabelOf(card.mode ?? 'flashcard');
  const faceDate = due.date || cnDay(Date.now());
  const faceHtml = cloze?.text ? clozeFaceHtml(cloze.text, cloze.blanks ?? []) : esc(frontOf(it));
  const where = itemWhere(it);

  const body = `
    <div data-mgd-regen-pane="setup">
    <div class="bzrv-mgd-rg-cols">
      <div class="bzrv-mgd-rg-col">
        <div class="bzrv-mgd-rg-sechead"><span class="bzrv-mgd-rg-label">${t('mgd.regen.modeTitle')}</span></div>
        <div class="bzrv-mgd-rg-modes" data-mgd-modes>${modeCards}</div>
        <div class="bzrv-mgd-rg-field">
          <div class="bzrv-mgd-rg-sechead">
            <span class="bzrv-mgd-rg-fhead">
              <label class="bzrv-mgd-rg-label" for="bzrv-mgd-regen-ask">${t('mgd.regen.ask')}</label>
              <span class="bzrv-mgd-rg-opt">${t('mgd.regen.optional')}</span>
            </span>
          </div>
          <textarea id="bzrv-mgd-regen-ask" class="bzrv-mgd-rg-area" data-mgd-regen-ask rows="3" placeholder="${esc(t('mgd.regen.askPh'))}"></textarea>
          <div class="bzrv-mgd-rg-chips">
            <button class="bzrv-mgd-rg-chip" type="button" data-fill="${esc(t('mgd.regen.qShortFill'))}">${t('mgd.regen.qShort')}</button>
            <button class="bzrv-mgd-rg-chip" type="button" data-fill="${esc(t('mgd.regen.qTermsFill'))}">${t('mgd.regen.qTerms')}</button>
            <button class="bzrv-mgd-rg-chip" type="button" data-fill="${esc(t('mgd.regen.qExampleFill'))}">${t('mgd.regen.qExample')}</button>
            <button class="bzrv-mgd-rg-chip" type="button" data-fill="${esc(t('mgd.regen.qCloseFill'))}">${t('mgd.regen.qClose')}</button>
          </div>
        </div>
      </div>
      <div class="bzrv-mgd-rg-col">
        <div class="bzrv-mgd-rg-sechead">
          <span class="bzrv-mgd-rg-label">${t('mgd.regen.currentCard')}</span>
          <span class="bzrv-mgd-rg-meta">${esc(faceDate)}</span>
        </div>
        <article class="bzrv-mgd-rg-prev">
          <div class="bzrv-mgd-rg-cardtext">${faceHtml}</div>
          <div class="bzrv-mgd-rg-cardfoot">
            <span>${esc(faceMeta)}</span>
            <span class="bzrv-mgd-rg-src">${esc(where)}</span>
          </div>
        </article>
        <div class="bzrv-mgd-rg-side">
          <span class="bzrv-mgd-rg-label">${t('mgd.regen.count')}</span>
          <div class="bzrv-mgd-rg-numseg" data-mgd-count>
            <button class="is-on" type="button" data-n="2" aria-pressed="true">2</button><button type="button" data-n="3" aria-pressed="false">3</button>
          </div>
        </div>
        <div class="bzrv-mgd-rg-side bzrv-mgd-rg-switchrow">
          <span class="bzrv-mgd-rg-label">${t('mgd.regen.overwrite')}</span>
          <label class="bzrv-mgd-rg-switch"><span class="bzrv-sr-only">${t('mgd.regen.overwrite')}</span><input type="checkbox" data-mgd-overwrite><i></i></label>
        </div>
      </div>
    </div>
    </div>
    <div data-mgd-regen-pane="cand" hidden></div>`;

  let closed = false;
  const dlg = openRichDialog({
    kicker: '',
    title: t('mgd.regen.title'),
    size: 'default',
    variant: 'regen',
    closeIcon: true,
    bodyHtml: body,
    hint: t('mgd.regen.genHint'),
    actions: [
      { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
      {
        label: t('mgd.regen.generate', { n: 2 }),
        kind: 'primary',
        icon: 'sparkles',
        onClick: () => void generate(),
      },
    ],
    onClose: () => {
      closed = true;
    },
  });

  const ask = dlg.body.querySelector<HTMLTextAreaElement>('[data-mgd-regen-ask]')!;
  let count = 2;
  let mode: import('./card-mode').CardMode = modeSeed;

  dlg.body.querySelectorAll<HTMLElement>('[data-mgd-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      mode = String(btn.dataset.mgdMode ?? 'flashcard') as import('./card-mode').CardMode;
      selectOne(dlg.body, '[data-mgd-mode]', btn);
    });
  });

  const chipParts = (): string[] =>
    ask.value.trim()
      ? ask.value
          .split(/[；;]\s*/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const syncChips = (): void => {
    const parts = chipParts();
    dlg.body.querySelectorAll<HTMLElement>('[data-fill]').forEach((btn) => {
      btn.classList.toggle('is-on', parts.includes(btn.dataset.fill ?? ''));
    });
  };
  dlg.body.querySelectorAll<HTMLElement>('[data-fill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const text = btn.dataset.fill ?? '';
      const parts = chipParts();
      const index = parts.indexOf(text);
      if (index >= 0) parts.splice(index, 1);
      else parts.push(text);
      ask.value = parts.join('；');
      syncChips();
      ask.focus();
    });
  });
  ask.addEventListener('input', syncChips);

  dlg.body.querySelectorAll<HTMLElement>('[data-mgd-count] button').forEach((btn) => {
    btn.addEventListener('click', () => {
      count = Number(btn.dataset.n) || 2;
      selectOne(dlg.body, '[data-mgd-count] button', btn);
      dlg.setActions([
        { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
        { label: t('mgd.regen.generate', { n: count }), kind: 'primary', icon: 'sparkles', onClick: () => void generate() },
      ]);
    });
  });

  type RegenEntry = NonNullable<Awaited<ReturnType<typeof import('./index').generateCardRegenerateDraft>>>;

  async function generate(): Promise<void> {
    const overwrite = !!dlg.body.querySelector<HTMLInputElement>('[data-mgd-overwrite]')?.checked;
    if (manual && !overwrite && mode === current) {
      notice(t('mgd.regen.needOverwrite'), 'warning');
      return;
    }
    const extra = ask.value.trim();
    dlg.setActions([
      { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
      { label: t('mgd.regen.generating'), kind: 'primary', loading: true, onClick: () => undefined },
    ]);

    const { generateCardRegenerateDraft } = await import('./index');
    const got: { entry: RegenEntry }[] = [];
    for (let i = 0; i < count; i++) {
      const entry = await generateCardRegenerateDraft(it.filePath, mode, undefined, { requirements: extra });
      if (closed) return;
      if (!entry) break;
      if (got.some((g) => JSON.stringify(g.entry.draft) === JSON.stringify(entry.draft))) continue;
      got.push({ entry });
    }
    if (!got.length) {
      const { aiReadyOrGuide } = await import('./ai-guide');
      const ready = await aiReadyOrGuide(t('mgd.regen.needsAi'), { beforeOpen: () => dlg.close() });
      if (ready) notice(t('mgd.regen.failed'), 'warning');
      dlg.close();
      return;
    }
    if (got.length === 1 && got[0].entry.reused && mode !== current) {
      const { applyCardRegenerateDraft } = await import('./index');
      const ok = await applyCardRegenerateDraft(got[0].entry);
      notice(ok ? t('mgd.regen.switched') : t('mgd.regen.failed'), ok ? 'success' : 'warning');
      dlg.close();
      if (ok) await opts.onCommitted();
      return;
    }
    renderCandidates(got.map((g) => g.entry));
  }

  function candidateMeta(entry: RegenEntry): string {
    const d = entry.draft as unknown as Record<string, unknown>;
    if (entry.mode === 'context') return t('mgd.regen.meta.context');
    if (d.cloze && typeof d.cloze === 'object') {
      const c = d.cloze as { blanks?: string[] };
      return t('mgd.regen.meta.blanks', { n: c.blanks?.length ?? 0 });
    }
    if (Array.isArray(d.questions)) {
      const first = d.questions[0] as { options?: string[] } | undefined;
      return t('mgd.regen.meta.quiz', { n: first?.options?.length ?? 4 });
    }
    if (d.qa && typeof d.qa === 'object') return t('mgd.regen.meta.qa');
    return modeLabelOf(entry.mode);
  }

  function candidateBody(entry: RegenEntry): string {
    const d = entry.draft as unknown as Record<string, unknown>;
    if (d.cloze && typeof d.cloze === 'object') {
      const c = d.cloze as { text?: string; blanks?: string[] };
      return `<span class="bzrv-mgd-rg-candtext">${clozeDraftHtml(c.text ?? '', c.blanks ?? [])}</span>`;
    }
    if (d.qa && typeof d.qa === 'object') {
      const qa = d.qa as { q?: string; a?: string };
      return `<span class="bzrv-mgd-rg-qaline"><span class="bzrv-mgd-rg-qalabel">${t('mgd.regen.qLabel')}</span><span class="bzrv-mgd-rg-qtext">${esc(qa.q ?? '')}</span></span>
        <span class="bzrv-mgd-rg-qaline"><span class="bzrv-mgd-rg-qalabel">${t('mgd.regen.aLabel')}</span><span class="bzrv-mgd-rg-atext">${esc(qa.a ?? '')}</span></span>`;
    }
    if (Array.isArray(d.questions)) {
      const first = d.questions[0] as { question?: string; options?: string[] } | undefined;
      const options = Array.isArray(first?.options) ? first.options : [];
      return `<span class="bzrv-mgd-rg-quizq">${esc(first?.question ?? '')}</span>
        <span class="bzrv-mgd-rg-choices">${options
          .map((opt, i) => `<span class="bzrv-mgd-rg-choice"><i>${String.fromCharCode(65 + i)}</i><span>${esc(opt)}</span></span>`)
          .join('')}</span>`;
    }
    return `<span class="bzrv-mgd-rg-candtext">${esc(frontOf(it))}</span>`;
  }

  function renderCandidates(entries: RegenEntry[]): void {
    const setup = dlg.body.querySelector<HTMLElement>('[data-mgd-regen-pane="setup"]')!;
    const pane = dlg.body.querySelector<HTMLElement>('[data-mgd-regen-pane="cand"]')!;
    dlg.root.querySelector<HTMLElement>('.bzrv-mgd-dlg')?.classList.add('is-compare');
    setup.hidden = true;
    pane.hidden = false;
    const letters = 'ABCDEF';
    dlg.setTitle(t('mgd.regen.pickTitle'));
    dlg.setHint('');
    setMarkup(pane, `
      <div class="bzrv-mgd-rg-candgrid is-n${Math.min(entries.length, 3)}">
        ${entries
          .map((entry, i) => {
            const on = i === 0;
            return `<button class="bzrv-mgd-rg-cand${on ? ' is-on' : ''}" type="button" data-mgd-cand="${i}" aria-pressed="${on}">
              <span class="bzrv-mgd-rg-candtop"><span class="bzrv-mgd-rg-candid">${letters[i] ?? String(i + 1)}</span><span class="bzrv-mgd-rg-candmeta">${esc(candidateMeta(entry))}</span></span>
              <span class="bzrv-mgd-rg-candbody">${candidateBody(entry)}</span>
              <span class="bzrv-mgd-rg-pick">${iconSpan('check')}</span>
            </button>`;
          })
          .join('')}
      </div>`);
    mountIcons(pane);

    let picked = 0;
    const foot = (): void => {
      dlg.setActions([
        { label: t('mgd.regen.backEdit'), kind: 'ghost', onClick: () => renderSetup() },
        { label: t('mgd.regen.use', { n: letters[picked] ?? String(picked + 1) }), kind: 'primary', onClick: () => void commit(entries[picked], letters[picked] ?? String(picked + 1)) },
      ]);
    };
    pane.querySelectorAll<HTMLElement>('[data-mgd-cand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        picked = Number(btn.dataset.mgdCand) || 0;
        selectOne(pane, '[data-mgd-cand]', btn);
        foot();
      });
    });
    foot();

    function renderSetup(): void {
      dlg.root.querySelector<HTMLElement>('.bzrv-mgd-dlg')?.classList.remove('is-compare');
      setup.hidden = false;
      pane.hidden = true;
      dlg.setTitle(t('mgd.regen.title'));
      dlg.setHint(t('mgd.regen.genHint'));
      dlg.setActions([
        { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
        { label: t('mgd.regen.generate', { n: count }), kind: 'primary', icon: 'sparkles', onClick: () => void generate() },
      ]);
    }
  }

  async function commit(entry: RegenEntry, letter: string): Promise<void> {
    dlg.setActions([{ label: t('mgd.regen.use', { n: letter }), kind: 'primary', loading: true, onClick: () => undefined }]);
    const { applyCardRegenerateDraft } = await import('./index');
    const ok = await applyCardRegenerateDraft(entry);
    notice(ok ? t('mgd.regen.applied', { n: letter }) : t('mgd.regen.failed'), ok ? 'success' : 'warning');
    dlg.close();
    if (ok) await opts.onCommitted();
  }
}

/* ================================================================== s6 */

export function openReverseDialog(opts: {
  item: ReviewItem;
  items: readonly ReviewItem[];
  onCreate: (opts: { ai: boolean }) => Promise<{ ok: boolean; message: string }>;
  onEditNew: (revKey: string) => void;
  onDone: (ok: boolean) => void | Promise<void>;
}): void {
  const it = opts.item;
  const card = it.card;
  if (!card || !card.qa?.q) return;
  const q = String(card.qa.q).trim();
  const a = String(card.qa.a ?? '').trim();
  const quota = quotaInfo(planCounts(opts.items));
  const quotaHtml = Number.isFinite(quota.limit)
    ? `<div class="bzrv-mgd-quota"><div class="bzrv-mgd-ql"><span>${t('mgd.rev.quota')}</span><b>${quota.used} / ${quota.limit}</b><span>${t('mgd.rev.quotaAfter', { used: quota.used + 1, limit: quota.limit })}</span></div><div class="bzrv-mgd-qb"><i style="width:${Math.min(100, Math.round((quota.used / quota.limit) * 100))}%"></i></div></div>`
    : `<div class="bzrv-mgd-quota"><div class="bzrv-mgd-ql"><span>${t('mgd.rev.quota')}</span><b>${t('mgd.rev.unlimited')}</b></div></div>`;

  const dlg = openRichDialog({
    kicker: t('mgd.rev.kick'),
    title: t('mgd.rev.title'),
    sub: `${itemWhere(it)} · ${itemMode(it)} · ${t('mgd.rev.qaPair')}`,
    size: 'mid',
    bodyHtml: `
      <div class="bzrv-mgd-flip">
        <div class="bzrv-mgd-fcardp">
          <div class="bzrv-mgd-lab">${t('mgd.rev.original')}</div>
          <div class="bzrv-mgd-q">${esc(q)}</div>
          <div class="bzrv-mgd-a">${esc(a || t('drawer.noAnswer'))}</div>
        </div>
        <div class="bzrv-mgd-swapcol"><span>${iconSpan('arrow-left-right')}</span></div>
        <div class="bzrv-mgd-fcardp is-rev">
          <div class="bzrv-mgd-lab">${t('mgd.rev.new')}</div>
          <div class="bzrv-mgd-q">${esc(a || q)}</div>
          <div class="bzrv-mgd-a">${esc(q)}</div>
        </div>
      </div>
      <div class="bzrv-mgd-facts">
        <div class="bzrv-mgd-fact">${iconSpan('check')}<span><b>${t('mgd.rev.fact1')}</b>${t('mgd.rev.fact1b')}</span></div>
        <div class="bzrv-mgd-fact">${iconSpan('check')}<span><b>${t('mgd.rev.fact2')}</b>${t('mgd.rev.fact2b')}</span></div>
        <div class="bzrv-mgd-fact">${iconSpan('check')}<span><b>${t('mgd.rev.fact3')}</b>${t('mgd.rev.fact3b')}</span></div>
      </div>
      <label class="bzrv-mgd-frow is-flat"><input type="checkbox" data-mgd-rev-ai><span>${t('mgd.rev.ai')}</span><span class="bzrv-mgd-why">${t('mgd.rev.aiWhy')}</span></label>
      <label class="bzrv-mgd-frow is-flat"><input type="checkbox" data-mgd-rev-edit><span>${t('mgd.rev.editAfter')}</span><span class="bzrv-mgd-why">${t('mgd.rev.optional')}</span></label>
      ${quotaHtml}
      <div class="bzrv-mgd-callout">${iconSpan('info')}<span>${t('mgd.rev.boundary')}</span></div>`,
    hint: t('mgd.rev.hint'),
    actions: [
      { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
      {
        label: t('mgd.rev.create'),
        kind: 'primary',
        icon: 'arrow-left-right',
        onClick: () => {
          void (async () => {
            const ai = !!dlg.body.querySelector<HTMLInputElement>('[data-mgd-rev-ai]')?.checked;
            dlg.setHint(ai ? t('mgd.rev.aiCreating') : t('mgd.rev.creating'), 'warn');
            const res = await opts.onCreate({ ai });
            notice(res.message, res.ok ? 'success' : 'warning');
            if (!res.ok) {
              dlg.setHint(res.message, 'warn');
              return;
            }
            const edit = !!dlg.body.querySelector<HTMLInputElement>('[data-mgd-rev-edit]')?.checked;
            dlg.close();
            await opts.onDone(true);
            if (edit) opts.onEditNew(`${it.filePath}#rev`);
          })();
        },
      },
    ],
  });
}

/* ================================================================== s7 */

export interface DeckTagSave {
  deck: string;
  tags: string[];
  bulk: boolean;
}

export function openDeckTagDialog(opts: {
  item: ReviewItem;
  items: readonly ReviewItem[];
  onSave: (values: DeckTagSave) => void | Promise<void>;
}): void {
  const it = opts.item;
  const all = opts.items;
  const model = buildDeckTagModel(all, it);
  const tagCounts = new Map<string, number>();
  for (const x of all) for (const tag of tagsOf(x)) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);

  /*
   * deck 是弹窗里的显示值：没有自建牌组时先显示推导出来的当前牌组，
   * 这样列表高亮的是用户实际看到的牌组，而不是一行抽象的「跟随来源」。
   * deckTouched 记录用户有没有动过牌组；只改标签时不要把推导值写死落库。
   */
  let deck = model.initialDeck || model.originalDeck;
  let deckTouched = false;
  let tags = [...model.initialTags];
  let bulk = false;
  let query = '';
  let tagDraft = '';
  const extraDecks: string[] = [];
  let resizeHandler: (() => void) | null = null;

  const body = `
    <div class="bzrv-mgd-deckgrid">
      <aside class="bzrv-mgd-deckpane">
        <div class="bzrv-mgd-deckpanehead">
          <div class="bzrv-mgd-deckpanetitle"><span>${t('mgd.deck.all')}</span><span class="bzrv-mgd-deckpanecount" data-mgd-deck-count></span></div>
          <button class="bzrv-mgd-deckquick" type="button" data-mgd-quickadd>${iconSpan('plus')}<span class="bzrv-sr-only">${t('mgd.deck.create')}</span></button>
        </div>
        <div class="bzrv-mgd-decksearch">
          <div class="bzrv-mgd-decksearchfield">
            ${iconSpan('search')}
            <input data-mgd-decksearch type="text" placeholder="${esc(t('mgd.deck.searchPh'))}" autocomplete="off">
            <span class="bzrv-mgd-deckkbd" data-mgd-deckkbd aria-hidden="true">/</span>
            <button class="bzrv-mgd-decksearchclear" type="button" data-mgd-decksearchclear hidden><span class="bzrv-sr-only">${t('mgd.deck.clearSearch')}</span><span aria-hidden="true">×</span></button>
          </div>
        </div>
        <div class="bzrv-mgd-decklistwrap">
          <div class="bzrv-mgd-decklist" data-mgd-decklist role="listbox"></div>
          <div class="bzrv-mgd-deckfade" data-mgd-deckfade aria-hidden="true"></div>
        </div>
        <div class="bzrv-mgd-deckcreate" data-mgd-createbar>
          <div class="bzrv-mgd-deckcreatetop"><span>${iconSpan('plus')}${t('mgd.deck.create')}</span><span>${t('mgd.deck.createHint')}</span></div>
          <div class="bzrv-mgd-deckcreaterow">
            <input data-mgd-newdeck type="text" maxlength="24" placeholder="${esc(t('mgd.deck.newPh'))}" autocomplete="off">
            <button class="bzrv-mgd-btn is-primary bzrv-mgd-deckcreatebtn" type="button" data-mgd-newdeck-go>${t('mgd.deck.newGo')}</button>
          </div>
          <div class="bzrv-mgd-deckcreateerr" data-mgd-createerr hidden></div>
        </div>
      </aside>
      <section class="bzrv-mgd-deckdetailwrap">
        <div class="bzrv-mgd-deckdetail" data-mgd-deckdetail></div>
        <div class="bzrv-mgd-deckdetailfade" data-mgd-deckdetailfade aria-hidden="true"></div>
      </section>
    </div>`;

  const dlg = openRichDialog({
    kicker: t('mgd.deck.kick'),
    title: t('decktag.title'),
    sub: `${contextOf(it)} · ${itemMode(it)}`,
    subIcon: 'book-open',
    size: 'wide',
    variant: 'deck',
    closeIcon: true,
    bodyHtml: body,
    hint: t('mgd.deck.hint'),
    autoFocus: false,
    // 有未保存改动时，点遮罩只抖一下，不关弹窗（保存/取消按钮仍可直接关）
    onMaskDismiss: () => {
      if (!deckTagDirty(model, deck, tags, bulk, deckTouched)) return;
      shakeDirty();
      return false;
    },
    actions: [
      { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
      { label: t('common.save'), kind: 'primary', onClick: () => void save() },
    ],
    onClose: () => {
      if (resizeHandler) window.removeEventListener('resize', resizeHandler);
    },
  });

  const shell = dlg.root.querySelector<HTMLElement>('.bzrv-mgd-dlg')!;
  const deckList = dlg.body.querySelector<HTMLElement>('[data-mgd-decklist]')!;
  const listFade = dlg.body.querySelector<HTMLElement>('[data-mgd-deckfade]')!;
  const detail = dlg.body.querySelector<HTMLElement>('[data-mgd-deckdetail]')!;
  const detailFade = dlg.body.querySelector<HTMLElement>('[data-mgd-deckdetailfade]')!;
  const searchInput = dlg.body.querySelector<HTMLInputElement>('[data-mgd-decksearch]')!;
  const searchClear = dlg.body.querySelector<HTMLElement>('[data-mgd-decksearchclear]')!;
  const newDeckInput = dlg.body.querySelector<HTMLInputElement>('[data-mgd-newdeck]')!;
  const createBar = dlg.body.querySelector<HTMLElement>('[data-mgd-createbar]')!;
  const createErr = dlg.body.querySelector<HTMLElement>('[data-mgd-createerr]')!;
  const countEl = dlg.body.querySelector<HTMLElement>('[data-mgd-deck-count]')!;
  const dirtyFlag = createSpan();
  dirtyFlag.className = 'bzrv-mgd-deckdirty';
  dirtyFlag.textContent = t('mgd.deck.dirty');
  dirtyFlag.hidden = true;
  const firstBtn = dlg.footer.querySelector('.bzrv-mgd-btn');
  dlg.footer.insertBefore(dirtyFlag, firstBtn);

  /** 脏表单点遮罩：抖动提示，不关（原实现挂在 overlay pointerdown 上，换共用壳后改走 onMaskDismiss） */
  function shakeDirty(): void {
    shell.classList.remove('is-shake');
    void shell.offsetWidth;
    shell.classList.add('is-shake');
    dirtyFlag.classList.remove('is-pulse');
    void dirtyFlag.offsetWidth;
    dirtyFlag.classList.add('is-pulse');
  }

  function countOf(name: string): number {
    return model.deckCounts.get(name) ?? 0;
  }

  function choices(): { name: string; count: number }[] {
    const list = extraDecks.map((name) => ({ name, count: 0 }));
    for (const x of model.deckChoices) {
      if (!list.some((y) => y.name === x.name)) list.push({ ...x });
    }
    return list;
  }

  function rows(): { name: string; count: number; follow: boolean }[] {
    const q = query.trim().toLowerCase();
    const out: { name: string; count: number; follow: boolean }[] = [];
    if (!q && offerSourceDeck(model)) out.push({ name: '', count: countOf(model.sourceDeck), follow: true });
    for (const c of choices()) {
      if (!q || c.name.toLowerCase().includes(q)) out.push({ ...c, follow: false });
    }
    return out;
  }

  function rowHtml(row: { name: string; count: number; follow: boolean }): string {
    const on = row.follow ? deckTouched && deck === '' : deck === row.name;
    return `<button class="bzrv-mgd-deckrow${row.follow ? ' is-follow' : ''}${on ? ' is-on' : ''}" type="button" role="option" aria-selected="${on ? 'true' : 'false'}" data-mgd-deck="${escAttr(row.name)}">
      ${iconSpan(row.follow ? 'rotate-cw' : 'folder')}
      <span class="bzrv-mgd-deckrowname">${esc(row.follow ? t('mgd.deck.follow') : row.name)}</span>
      ${row.follow ? `<span class="bzrv-mgd-deckrowbadge">${t('mgd.deck.default')}</span>` : `<span class="bzrv-mgd-deckrowcnt">${row.count}</span>`}
      <span class="bzrv-mgd-deckrowcheck">${iconSpan('check')}</span>
    </button>`;
  }

  function updateListFade(): void {
    const more = deckList.scrollHeight > deckList.clientHeight + 2;
    const atBottom = deckList.scrollTop + deckList.clientHeight >= deckList.scrollHeight - 3;
    listFade.classList.toggle('is-on', more && !atBottom);
  }

  function updateDetailFade(): void {
    const more = detail.scrollHeight > detail.clientHeight + 2;
    const atBottom = detail.scrollTop + detail.clientHeight >= detail.scrollHeight - 3;
    detailFade.classList.toggle('is-on', more && !atBottom);
  }

  function rowEl(name: string): HTMLElement | undefined {
    return Array.from(deckList.querySelectorAll<HTMLElement>('[data-mgd-deck]')).find(
      (x) => (x.dataset.mgdDeck ?? '') === name,
    );
  }

  function ensureVisible(name: string): void {
    const row = rowEl(name);
    if (!row) return;
    const rr = row.getBoundingClientRect();
    const br = deckList.getBoundingClientRect();
    if (rr.top < br.top) deckList.scrollTop -= br.top - rr.top + 4;
    else if (rr.bottom > br.bottom) deckList.scrollTop += rr.bottom - br.bottom + 4;
  }

  function flashRow(name: string): void {
    const row = rowEl(name);
    if (!row) return;
    row.classList.remove('is-flash');
    void row.offsetWidth;
    row.classList.add('is-flash');
  }

  function renderList(opts: { resetScroll?: boolean; flash?: string } = {}): void {
    const prev = deckList.scrollTop;
    const list = rows();
    if (!list.length) {
      setMarkup(
        deckList,
        `<div class="bzrv-mgd-deckempty">${iconSpan('search')}<p>${esc(t('mgd.deck.searchEmpty', { q: query.trim() }))}</p><button class="bzrv-mgd-deckemptybtn" type="button" data-mgd-createfromsearch>${t('mgd.deck.createFromSearch')}</button></div>`,
      );
    } else {
      setMarkup(deckList, list.map(rowHtml).join(''));
    }
    mountIcons(deckList);
    deckList.scrollTop = opts.resetScroll ? 0 : prev;
    countEl.textContent = String(choices().length);
    window.requestAnimationFrame(() => {
      if (opts.flash !== undefined) {
        flashRow(opts.flash);
        ensureVisible(opts.flash);
      }
      updateListFade();
    });
  }

  function noteText(): string {
    const target = targetDeckOf(model, deck);
    const current = target === model.originalDeck;
    const total = countOf(target);
    const other = otherCountOf(model, deck);
    const originalOther = Math.max(0, countOf(model.originalDeck) - 1);
    if (bulk) return t('mgd.deck.noteBulk', { n: originalOther });
    if (total === 0) return t('mgd.deck.noteEmpty');
    if (current) return other > 0 ? t('mgd.deck.note', { n: other }) : t('mgd.deck.noteFirst');
    return t('mgd.deck.noteMove', { n: total });
  }

  function detailHtml(): string {
    const target = targetDeckOf(model, deck);
    const current = target === model.originalDeck;
    const total = countOf(target);
    const others = all.filter((x) => x !== it && deckOf(x) === target).slice(0, 4);
    const originalOther = Math.max(0, countOf(model.originalDeck) - 1);
    const due = dueInfo(it);
    const stability = Number.isFinite(Number(it.stability))
      ? `${Number(it.stability).toFixed(1)} ${t('mgd.deck.days')}`
      : '—';
    const bulkRow =
      originalOther > 0 && deck !== ''
        ? `<label class="bzrv-mgd-frow is-flat bzrv-mgd-deckbulk"><input type="checkbox" data-mgd-bulk${bulk ? ' checked' : ''}><span>${esc(t('mgd.deck.bulk', { deck: model.originalDeck, n: originalOther }))}</span><span class="bzrv-mgd-why">${t('mgd.deck.bulkTag')}</span></label>`
        : '';
    const empty =
      total === 0
        ? `<div class="bzrv-mgd-deckempty"><div class="bzrv-mgd-deckemptyart" aria-hidden="true"><span></span><span></span><span>${iconSpan('plus')}</span></div><p class="bzrv-mgd-deckemptytitle">${t('mgd.deck.emptyTitle')}</p><p class="bzrv-mgd-deckemptysub">${t('mgd.deck.emptySub')}</p></div>`
        : `<div class="bzrv-mgd-decksection"><h5>${t('mgd.deck.others')}</h5><span>${t('mgd.deck.othersCount', { n: total })}</span></div>${
            others.length
              ? `<div class="bzrv-mgd-deckotherlist">${others
                  .map(
                    (x) =>
                      `<article class="bzrv-mgd-deckother"><p>${esc(frontOf(x))}</p><span>${esc(dueInfo(x).date || dueInfo(x).text)}</span></article>`,
                  )
                  .join('')}</div>`
              : `<p class="bzrv-mgd-decknoothers">${t('mgd.deck.noOthers')}</p>`
          }`;
    const bottomNote =
      total === 0
        ? ''
        : `<div class="bzrv-mgd-decknote">${iconSpan('info')}<span>${esc(noteText())}</span></div>`;
    return `<div class="bzrv-mgd-deckdetailinner">
      <div class="bzrv-mgd-deckcard">
        <div class="bzrv-mgd-deckcardtop"><span>${t('mgd.deck.currentCard')}</span><span>${esc(due.date || due.text)}</span></div>
        <p class="bzrv-mgd-deckq">${esc(frontOf(it))}</p>
        <div class="bzrv-mgd-decksrc">${esc(itemWhere(it))} · ${esc(itemMode(it))}</div>
        <div class="bzrv-mgd-deckstats"><span>${t('mgd.deck.nextDue')}<b>${t('mgd.deck.unchanged')}</b></span><span>${t('mgd.deck.stability')}<b>${stability}</b></span></div>
      </div>
      <div class="bzrv-mgd-deckeyebrow${current ? '' : ' is-preview'}"><span class="bzrv-mgd-deckdot" aria-hidden="true"></span><span>${current ? t('mgd.deck.belongs') : t('mgd.deck.moveTo')}</span></div>
      <div class="bzrv-mgd-decktitleline"><h4 class="bzrv-mgd-decktitle">${esc(target)}</h4><span class="bzrv-mgd-deckpill">${total ? t('mgd.deck.cardsN', { n: total }) : t('mgd.deck.emptyDeck')}</span></div>
      <div class="bzrv-mgd-decktags" data-mgd-tagbox>
        <input data-mgd-taginput type="text" maxlength="24" placeholder="${esc(t('mgd.deck.addTagPh'))}" value="${escAttr(tagDraft)}" autocomplete="off">
      </div>
      <div class="bzrv-mgd-decksuggest" data-mgd-tagsuggest></div>
      ${bulkRow}
      ${empty}
      ${bottomNote}
    </div>`;
  }

  function renderChips(): void {
    const box = detail.querySelector<HTMLElement>('[data-mgd-tagbox]');
    const input = box?.querySelector<HTMLInputElement>('[data-mgd-taginput]');
    if (!box || !input) return;
    box.findAll('.bzrv-mgd-decktag').forEach((x) => x.remove());
    for (const tag of tags) {
      const chip = createSpan();
      chip.className = 'bzrv-mgd-decktag';
      setMarkup(
        chip,
        `<span>${esc(tag)}</span><button type="button" data-tagdel="${escAttr(tag)}"><span class="bzrv-sr-only">${esc(t('mgd.deck.removeTag', { tag }))}</span><span aria-hidden="true">×</span></button>`,
      );
      box.insertBefore(chip, input);
    }
    input.value = tagDraft;
  }

  function renderSuggest(): void {
    const box = detail.querySelector<HTMLElement>('[data-mgd-tagsuggest]');
    if (!box) return;
    const next = [...tagCounts.entries()]
      .filter(([tag]) => !tags.includes(tag))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
      .slice(0, 4);
    box.hidden = next.length === 0;
    setMarkup(
      box,
      next
        .map(
          ([tag, n]) =>
            `<button class="bzrv-mgd-decksg" type="button" data-mgd-tag="${escAttr(tag)}">${esc(tag)} · ${n}</button>`,
        )
        .join(''),
    );
    mountIcons(box);
  }

  function renderFooter(): void {
    dirtyFlag.hidden = !deckTagDirty(model, deck, tags, bulk, deckTouched);
  }

  function renderDetail(opts: { resetScroll?: boolean } = {}): void {
    const prev = detail.scrollTop;
    setMarkup(detail, detailHtml());
    mountIcons(detail);
    renderChips();
    renderSuggest();
    detail.scrollTop = opts.resetScroll ? 0 : prev;
    window.requestAnimationFrame(updateDetailFade);
    renderFooter();
  }

  function setCreateError(text: string, tone: 'error' | 'ok' = 'error'): void {
    createErr.textContent = text;
    createErr.hidden = !text;
    createErr.classList.toggle('is-ok', tone === 'ok');
  }

  function shakeCreate(): void {
    createBar.classList.remove('is-shake');
    void createBar.offsetWidth;
    createBar.classList.add('is-shake');
  }

  function selectDeck(name: string, flash = false): void {
    setCreateError('');
    if (deck === name) {
      if (flash) renderList({ flash: name });
      return;
    }
    const hadFocus = deckList.contains(document.activeElement);
    deck = name;
    deckTouched = true;
    if (!deck) bulk = false;
    renderList({ flash: flash ? name : undefined });
    renderDetail({ resetScroll: true });
    renderFooter();
    if (hadFocus) rowEl(name)?.focus();
  }

  function addTag(raw: string): void {
    const tag = String(raw ?? '').trim().replace(/^#+/, '');
    if (!tag) return;
    if (!tags.includes(tag)) tags.push(tag);
    tagDraft = '';
    renderChips();
    renderSuggest();
    renderFooter();
  }

  function createDeck(): void {
    const name = normalizeDeckName(newDeckInput.value);
    if (!name) {
      setCreateError(t('mgd.deck.nameRequired'));
      shakeCreate();
      newDeckInput.focus();
      return;
    }
    const exists = choices().find((x) => normalizeDeckName(x.name) === name);
    if (exists) {
      query = '';
      searchInput.value = '';
      searchClear.hidden = true;
      newDeckInput.value = '';
      selectDeck(exists.name, true);
      setCreateError(t('mgd.deck.exists', { name: exists.name }), 'ok');
      return;
    }
    extraDecks.unshift(name);
    query = '';
    searchInput.value = '';
    searchClear.hidden = true;
    newDeckInput.value = '';
    selectDeck(name, true);
    setCreateError(t('mgd.deck.created', { name }), 'ok');
  }

  async function save(): Promise<void> {
    if (!deckTagDirty(model, deck, tags, bulk, deckTouched)) {
      dlg.close();
      return;
    }
    await opts.onSave({
      deck: deckTouched ? normalizeDeckName(deck) : model.initialDeck,
      tags: [...tags],
      bulk,
    });
    dlg.close();
  }

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    searchClear.hidden = !query;
    renderList({ resetScroll: true });
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
    const first = rows()[0];
    if (!first) return;
    e.preventDefault();
    selectDeck(first.name, true);
    searchInput.blur();
  });
  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    query = '';
    searchClear.hidden = true;
    renderList({ resetScroll: true });
    searchInput.focus();
  });

  newDeckInput.addEventListener('input', () => setCreateError(''));
  newDeckInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    createDeck();
  });
  dlg.body.querySelector<HTMLElement>('[data-mgd-newdeck-go]')?.addEventListener('click', createDeck);
  dlg.body.querySelector<HTMLElement>('[data-mgd-quickadd]')?.addEventListener('click', () => {
    newDeckInput.focus();
  });

  deckList.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('[data-mgd-createfromsearch]')) {
      const name = query.trim();
      newDeckInput.value = name;
      setCreateError('');
      newDeckInput.focus();
      newDeckInput.setSelectionRange(name.length, name.length);
      return;
    }
    const row = target.closest<HTMLElement>('[data-mgd-deck]');
    if (row) selectDeck(row.dataset.mgdDeck ?? '');
  });
  deckList.addEventListener('scroll', updateListFade);

  detail.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const del = target.closest<HTMLElement>('[data-tagdel]');
    if (del) {
      tags = tags.filter((x) => x !== del.dataset.tagdel);
      renderChips();
      renderSuggest();
      renderFooter();
      detail.querySelector<HTMLInputElement>('[data-mgd-taginput]')?.focus();
      return;
    }
    const sg = target.closest<HTMLElement>('[data-mgd-tag]');
    if (sg) {
      addTag(sg.dataset.mgdTag ?? '');
      detail.querySelector<HTMLInputElement>('[data-mgd-taginput]')?.focus();
      return;
    }
    if (target.closest('[data-mgd-tagbox]')) {
      detail.querySelector<HTMLInputElement>('[data-mgd-taginput]')?.focus();
    }
  });
  detail.addEventListener('keydown', (e) => {
    const input = (e.target as HTMLElement).closest<HTMLInputElement>('[data-mgd-taginput]');
    if (!input) return;
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      addTag(input.value);
    } else if (e.key === 'Backspace' && !input.value && tags.length) {
      e.preventDefault();
      tags.pop();
      tagDraft = '';
      renderChips();
      renderSuggest();
      renderFooter();
    }
  });
  detail.addEventListener('input', (e) => {
    if ((e.target as HTMLElement).matches('[data-mgd-taginput]')) {
      tagDraft = (e.target as HTMLInputElement).value;
    }
  });
  detail.addEventListener('change', (e) => {
    if ((e.target as HTMLElement).matches('[data-mgd-bulk]')) {
      bulk = (e.target as HTMLInputElement).checked;
      renderDetail();
      detail.querySelector<HTMLInputElement>('[data-mgd-bulk]')?.focus();
    }
  });
  detail.addEventListener('scroll', updateDetailFade);

  dlg.root.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    const typing = target.matches('input, textarea, select');
    if (e.key === 'Escape') {
      if (target === searchInput && searchInput.value) {
        e.preventDefault();
        e.stopPropagation();
        searchInput.value = '';
        query = '';
        searchClear.hidden = true;
        renderList({ resetScroll: true });
      } else if (target === newDeckInput && newDeckInput.value) {
        e.preventDefault();
        e.stopPropagation();
        newDeckInput.value = '';
        setCreateError('');
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void save();
      return;
    }
    if (e.key === '/' && !typing) {
      e.preventDefault();
      searchInput.focus();
      return;
    }
    if (!typing && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const list = rows();
      if (!list.length) return;
      e.preventDefault();
      let idx = list.findIndex((x) => x.name === deck);
      if (idx < 0) idx = 0;
      idx = e.key === 'ArrowDown' ? (idx + 1) % list.length : idx <= 0 ? list.length - 1 : idx - 1;
      selectDeck(list[idx].name, true);
    }
  });

  resizeHandler = () => {
    updateListFade();
    updateDetailFade();
  };
  window.addEventListener('resize', resizeHandler);

  renderList({ resetScroll: true });
  renderDetail({ resetScroll: true });
  renderFooter();
}

/* ================================================================== s8 */

export type BuryChoice = 'today' | '1' | '3' | 'custom';

export function openBuryDialog(opts: {
  item: ReviewItem;
  onApply: (untilIso: string) => void | Promise<void>;
}): void {
  const it = opts.item;
  const due = dueInfo(it);
  const now = new Date();
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 0, 0);
  const one = addDays(now, 1, 8);
  const three = addDays(now, 3, 8);
  let choice: BuryChoice = '1';
  let custom = addDays(now, 2, 8);

  const body = `
    <div class="bzrv-mgd-statusband">
      <span class="bzrv-mgd-sic">${iconSpan('clock')}</span>
      <span class="bzrv-mgd-st"><b>${t('mgd.bury.band', { due: due.text })}</b><span>${t('mgd.bury.bandSub', { date: due.date || cnDay(it.nextReviewDate) })}</span></span>
      <span class="bzrv-mgd-badge">${t('mgd.bury.inLearning')}</span>
    </div>
    <div class="bzrv-mgd-field">
      <label>${t('mgd.bury.duration')}</label>
      <div class="bzrv-mgd-opts is-two" data-mgd-durs>
        <button class="bzrv-mgd-opt" type="button" data-dur="today"><span class="bzrv-mgd-opt-t">${t('mgd.bury.today')}</span><span class="bzrv-mgd-opt-d">${t('mgd.bury.todayHint')}</span></button>
        <button class="bzrv-mgd-opt is-on" type="button" data-dur="1"><span class="bzrv-mgd-opt-t">${t('mgd.bury.one')}</span><span class="bzrv-mgd-opt-d">${t('mgd.bury.oneHint')}</span></button>
        <button class="bzrv-mgd-opt" type="button" data-dur="3"><span class="bzrv-mgd-opt-t">${t('mgd.bury.three')}</span><span class="bzrv-mgd-opt-d">${t('mgd.bury.threeHint', { date: cnDay(three) })}</span></button>
        <button class="bzrv-mgd-opt" type="button" data-dur="custom"><span class="bzrv-mgd-opt-t">${t('mgd.bury.custom')}</span><span class="bzrv-mgd-opt-d">${t('mgd.bury.customHint')}</span></button>
      </div>
      <div class="bzrv-mgd-field" data-mgd-customwrap hidden>
        <input class="bzrv-mgd-input" type="date" data-mgd-customdate value="${dateKey(custom)}">
      </div>
    </div>
    <div class="bzrv-mgd-callout is-accent">${iconSpan('calendar')}<span><b data-mgd-when></b><br><span data-mgd-when-sub></span></span></div>
    ${hintLineHtml(t('mgd.bury.diff'))}`;

  const dlg = openRichDialog({
    kicker: t('mgd.bury.kick'),
    title: t('mgd.bury.title'),
    sub: `${it.name} · ${due.text}`,
    size: 'narrow',
    bodyHtml: body,
    hint: t('mgd.bury.hint'),
    actions: [
      { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
      { label: t('mgd.bury.action'), kind: 'primary', icon: 'eye-off', onClick: () => void go() },
    ],
  });

  const when = dlg.body.querySelector<HTMLElement>('[data-mgd-when]')!;
  const whenSub = dlg.body.querySelector<HTMLElement>('[data-mgd-when-sub]')!;
  const customWrap = dlg.body.querySelector<HTMLElement>('[data-mgd-customwrap]')!;

  function target(): Date {
    if (choice === 'today') return endOfToday;
    if (choice === '3') return three;
    if (choice === 'custom') {
      const d = parseKey(customKey());
      return d;
    }
    return one;
  }
  function customKey(): string {
    return dlg.body.querySelector<HTMLInputElement>('[data-mgd-customdate]')?.value || dateKey(custom);
  }
  function render(): void {
    const d = target();
    when.textContent = t('mgd.bury.when', { time: cnDayTime(d) });
    const hours = Math.max(1, Math.round((d.getTime() - Date.now()) / 3600000));
    const human = hours <= 24 ? t('mgd.bury.hours', { n: hours }) : t('mgd.bury.days', { n: Math.round(hours / 24) });
    whenSub.textContent = t('mgd.bury.whenSub', { human });
    customWrap.hidden = choice !== 'custom';
  }
  dlg.body.querySelectorAll<HTMLElement>('[data-dur]').forEach((btn) => {
    btn.addEventListener('click', () => {
      choice = (btn.dataset.dur as BuryChoice) ?? '1';
      selectOne(dlg.body, '[data-dur]', btn);
      render();
    });
  });
  dlg.body.querySelector<HTMLInputElement>('[data-mgd-customdate]')?.addEventListener('change', () => {
    custom = parseKey(customKey());
    render();
  });

  async function go(): Promise<void> {
    const d = target();
    if (d.getTime() <= Date.now()) {
      notice(t('mgd.bury.past'), 'warning');
      return;
    }
    await opts.onApply(d.toISOString());
    dlg.close();
  }
  render();
}

/* ================================================================== s9 */

export function openRestoreDialog(opts: {
  item: ReviewItem;
  onRestore: (openReview: boolean) => void | Promise<void>;
}): void {
  const it = opts.item;
  const buried = isBuried(it);
  const suspended = !!it.suspended && !buried;
  let tab: 'suspend' | 'bury' = buried ? 'bury' : 'suspend';
  const st = Number(it.stability);
  const df = Number(it.difficulty);
  const hist = (it.reviewHistory ?? []).length;
  const nextMs = it.nextReviewDate ? new Date(it.nextReviewDate).getTime() : NaN;
  const rawOverdue = Number.isFinite(nextMs)
    ? Math.max(0, Math.round((startOfDay(Date.now()) - startOfDay(nextMs)) / DAY))
    : 0;
  const nextDueText = it.nextReviewDate
    ? `${cnDay(it.nextReviewDate)}${rawOverdue ? ` · ${t('mgd.restore.overdue', { n: rawOverdue })}` : ''}`
    : t('mgd.restore.noDue');

  const body = `
    <div class="bzrv-mgd-tabs" data-mgd-rtabs>
      <button class="bzrv-mgd-tab${tab === 'suspend' ? ' is-on' : ''}" type="button" data-rtab="suspend">${t('mgd.restore.suspendTab')}</button>
      <button class="bzrv-mgd-tab${tab === 'bury' ? ' is-on' : ''}" type="button" data-rtab="bury">${t('mgd.restore.buryTab')}</button>
    </div>
    <div class="bzrv-mgd-statusband" data-mgd-rband>
      <span class="bzrv-mgd-sic">${iconSpan(tab === 'bury' ? 'eye-off' : 'pause')}</span>
      <span class="bzrv-mgd-st"><b data-mgd-rband-t></b><span data-mgd-rband-s></span></span>
      <span class="bzrv-mgd-badge" data-mgd-rband-b></span>
    </div>
    <div class="bzrv-mgd-restore-preview">
      <div class="bzrv-mgd-rpline"><span class="bzrv-mgd-k">${t('mgd.restore.nextDue')}</span><span>${esc(nextDueText)}</span></div>
      <div class="bzrv-mgd-rpline"><span class="bzrv-mgd-k">${t('mgd.restore.after')}</span><span data-mgd-after></span></div>
      <div class="bzrv-mgd-rpline"><span class="bzrv-mgd-k">${t('mgd.restore.same')}</span><span>${t('mgd.restore.sameVal', {
        s: Number.isFinite(st) ? st.toFixed(1) : '—',
        d: Number.isFinite(df) ? df.toFixed(1) : '—',
        n: hist,
      })}</span></div>
    </div>
    <label class="bzrv-mgd-frow is-flat"><input type="checkbox" data-mgd-goreview><span>${t('mgd.restore.goReview')}</span><span class="bzrv-mgd-why">${t('mgd.rev.optional')}</span></label>
    <div class="bzrv-mgd-callout">${iconSpan('info')}<span>${t('mgd.restore.boundary')}</span></div>`;

  const dlg = openRichDialog({
    kicker: t('mgd.restore.kick'),
    title: t('mgd.restore.title'),
    sub: `${itemWhere(it)} · ${itemMode(it)}`,
    size: 'mid',
    bodyHtml: body,
    hint: t('mgd.restore.hint'),
    actions: [
      { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
      { label: t('mgd.restore.action'), kind: 'primary', icon: 'rotate-ccw', onClick: () => void go() },
    ],
  });

  function renderBand(): void {
    const isBury = tab === 'bury';
    const active = isBury ? buried : suspended;
    const tEl = dlg.body.querySelector<HTMLElement>('[data-mgd-rband-t]')!;
    const sEl = dlg.body.querySelector<HTMLElement>('[data-mgd-rband-s]')!;
    const bEl = dlg.body.querySelector<HTMLElement>('[data-mgd-rband-b]')!;
    const after = dlg.body.querySelector<HTMLElement>('[data-mgd-after]')!;
    if (isBury) {
      tEl.textContent = active ? t('mgd.restore.buried', { date: cnDay(it.buriedUntil) }) : t('mgd.restore.notBuried');
      sEl.textContent = active ? t('mgd.restore.buriedSub') : t('mgd.restore.notBuriedSub');
      bEl.textContent = t('mgd.restore.buryTab');
    } else {
      const days = Number.isFinite(new Date(String(it.suspendedAt ?? '')).getTime())
        ? Math.max(1, Math.round((Date.now() - new Date(String(it.suspendedAt)).getTime()) / DAY))
        : null;
      tEl.textContent = active ? (days ? t('mgd.restore.suspendedDays', { n: days }) : t('mgd.restore.suspended')) : t('mgd.restore.notSuspended');
      sEl.textContent = active
        ? (it.suspendedAt ? t('mgd.restore.suspendedSub', { date: cnDay(it.suspendedAt) }) : t('mgd.restore.suspendedSubNoDate'))
        : t('mgd.restore.notSuspendedSub');
      bEl.textContent = t('mgd.restore.suspendTab');
    }
    const nextMs = it.nextReviewDate ? new Date(it.nextReviewDate).getTime() : NaN;
    const isDue = Number.isFinite(nextMs) && startOfDay(nextMs) <= startOfDay(Date.now());
    setMarkup(after, isDue
      ? `<b>${t('mgd.restore.afterNow')}</b>${t('mgd.restore.afterNowB')}`
      : t('mgd.restore.afterLater', { date: cnDay(it.nextReviewDate) }));
    const restoreBtn = dlg.footer.querySelectorAll<HTMLButtonElement>('.bzrv-mgd-btn');
    const last = restoreBtn[restoreBtn.length - 1];
    if (last) last.disabled = !active;
  }
  dlg.body.querySelectorAll<HTMLElement>('[data-rtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tab = (btn.dataset.rtab as 'suspend' | 'bury') ?? 'suspend';
      selectOne(dlg.body, '[data-rtab]', btn);
      renderBand();
    });
  });
  async function go(): Promise<void> {
    const active = tab === 'bury' ? buried : suspended;
    if (!active) return;
    const openReview = !!dlg.body.querySelector<HTMLInputElement>('[data-mgd-goreview]')?.checked;
    await opts.onRestore(openReview);
    dlg.close();
  }
  renderBand();
}

/* ================================================================== s10 */

export function openScheduleDialog(opts: {
  item: ReviewItem;
  items: readonly ReviewItem[];
  onSave: (iso: string) => void | Promise<void>;
}): void {
  const it = opts.item;
  const today = startOfDay(Date.now());
  const initial = today + DAY;
  let selected = initial;
  let cursor = new Date(selected);
  cursor.setDate(1);
  cursor.setHours(0, 0, 0, 0);

  const counts = new Map<string, number>();
  for (const x of opts.items) {
    if (x.completed || x.isCompleted || x.suspended) continue;
    if (!x.nextReviewDate) continue;
    const ms = new Date(x.nextReviewDate).getTime();
    if (!Number.isFinite(ms)) continue;
    const k = dateKey(new Date(ms));
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }

  const body = `
    <div class="bzrv-mgd-cols">
      <div>
        <div class="bzrv-mgd-suggest is-tight">
          <button class="bzrv-mgd-sg" type="button" data-jump="1">${t('mgd.sch.tomorrow')}</button>
          <button class="bzrv-mgd-sg" type="button" data-jump="3">${t('mgd.sch.three')}</button>
          <button class="bzrv-mgd-sg" type="button" data-jump="7">${t('mgd.sch.week')}</button>
          <button class="bzrv-mgd-sg" type="button" data-jump="14">${t('mgd.sch.twoWeeks')}</button>
          <button class="bzrv-mgd-sg" type="button" data-jump="end">${t('mgd.sch.monthEnd')}</button>
        </div>
        <div class="bzrv-mgd-calwrap">
          <div class="bzrv-mgd-calhead"><b data-mgd-cal-title></b><span class="bzrv-mgd-sp"></span><button type="button" data-mgd-cal-prev>${iconSpan('chevron-left')}</button><button type="button" data-mgd-cal-next>${iconSpan('chevron-right')}</button></div>
          <div class="bzrv-mgd-cgrid" data-mgd-cal-grid></div>
          <div class="bzrv-mgd-callegend"><span><i></i>${t('mgd.sch.legend')}</span><span>· ${t('mgd.sch.legendTap')}</span></div>
        </div>
      </div>
      <div>
        <div class="bzrv-mgd-h3"><span>${t('mgd.sch.change')}</span></div>
        <div class="bzrv-mgd-prev" style="margin-top:0">
          <div class="bzrv-mgd-kicker">${t('mgd.sch.current')}</div>
          <div class="bzrv-mgd-schcur">${esc(it.nextReviewDate ? `${cnDay(it.nextReviewDate)}${dueInfo(it).overdue ? ` · ${t('mgd.sch.overdue', { n: dueInfo(it).overdue })}` : ''}` : t('mgd.restore.noDue'))}</div>
          <div class="bzrv-mgd-scharrow">${iconSpan('rotate-cw')}<span>${t('mgd.sch.to')}</span><i></i></div>
          <div class="bzrv-mgd-schnew" data-mgd-newdate></div>
          <div class="bzrv-mgd-meta" data-mgd-gap></div>
        </div>
        <div class="bzrv-mgd-restore-preview">
          <div class="bzrv-mgd-rpline"><span class="bzrv-mgd-k">${t('mgd.sch.load')}</span><span data-mgd-load></span></div>
          <div class="bzrv-mgd-rpline"><span class="bzrv-mgd-k">${t('mgd.sch.params')}</span><span>${t('mgd.sch.paramsVal', { s: Number.isFinite(Number(it.stability)) ? Number(it.stability).toFixed(1) : '—', d: Number.isFinite(Number(it.difficulty)) ? Number(it.difficulty).toFixed(1) : '—' })}</span></div>
        </div>
        <button class="bzrv-mgd-sg" type="button" data-mgd-fsrs style="margin-top:9px"></button>
        <div class="bzrv-mgd-callout is-warn">${iconSpan('alert-triangle')}<span>${t('mgd.sch.warn')}</span></div>
      </div>
    </div>`;

  const dlg = openRichDialog({
    kicker: t('mgd.sch.kick'),
    title: t('mgd.sch.title'),
    sub: `${it.name} · ${it.nextReviewDate
      ? (dueInfo(it).overdue
        ? t('mgd.sch.subOverdue', { date: cnDay(it.nextReviewDate), n: dueInfo(it).overdue })
        : t('mgd.sch.subPlain', { date: cnDay(it.nextReviewDate) }))
      : t('mgd.restore.noDue')}`,
    size: 'wide',
    bodyHtml: body,
    hint: t('mgd.sch.hint'),
    actions: [
      { label: t('common.cancel'), kind: 'ghost', onClick: () => dlg.close() },
      { label: t('mgd.sch.save'), kind: 'primary', onClick: () => void save() },
    ],
  });

  const title = dlg.body.querySelector<HTMLElement>('[data-mgd-cal-title]')!;
  const grid = dlg.body.querySelector<HTMLElement>('[data-mgd-cal-grid]')!;

  function renderCal(): void {
    title.textContent = t('mgd.sch.monthTitle', { y: cursor.getFullYear(), m: cursor.getMonth() + 1 });
    const first = new Date(cursor);
    const weekday = (first.getDay() + 6) % 7; // Monday first
    const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const prevDays = new Date(first.getFullYear(), first.getMonth(), 0).getDate();
    let cells = ['一', '二', '三', '四', '五', '六', '日']
      .map((d) => `<span class="bzrv-mgd-dn">${d}</span>`)
      .join('');
    for (let i = 0; i < weekday; i++) {
      const n = prevDays - weekday + i + 1;
      cells += `<button class="bzrv-mgd-cday is-mute" type="button"><span class="bzrv-mgd-num">${n}</span></button>`;
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const date = new Date(first.getFullYear(), first.getMonth(), d);
      const k = dateKey(date);
      const n = counts.get(k) ?? 0;
      const cls = [
        'bzrv-mgd-cday',
        startOfDay(date.getTime()) === today ? 'is-today' : '',
        startOfDay(date.getTime()) === selected ? 'is-sel' : '',
      ].filter(Boolean).join(' ');
      const dots = n > 0 ? `<span class="bzrv-mgd-dts">${'<i></i>'.repeat(Math.min(3, n >= 10 ? 3 : n >= 5 ? 2 : 1))}</span>` : '';
      cells += `<button class="${cls}" type="button" data-date="${k}" data-count="${n}"><span class="bzrv-mgd-num">${d}</span>${dots}</button>`;
    }
    const tail = (7 - ((weekday + daysInMonth) % 7)) % 7;
    for (let i = 1; i <= tail; i++) cells += `<button class="bzrv-mgd-cday is-mute" type="button"><span class="bzrv-mgd-num">${i}</span></button>`;
    setMarkup(grid, cells);
    grid.querySelectorAll<HTMLElement>('[data-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selected = startOfDay(parseKey(String(btn.dataset.date)).getTime());
        renderCal();
        renderRight();
      });
    });
  }

  function fsrsDate(): Date {
    const s = Number(it.stability);
    const days = Number.isFinite(s) ? Math.max(1, Math.min(60, Math.round(s))) : 3;
    return addDays(new Date(), days, 8);
  }

  function renderRight(): void {
    const sel = new Date(selected);
    const newEl = dlg.body.querySelector<HTMLElement>('[data-mgd-newdate]')!;
    newEl.textContent = cnDay(sel);
    const gap = Math.round((selected - today) / DAY);
    dlg.body.querySelector<HTMLElement>('[data-mgd-gap]')!.textContent =
      gap === 0 ? t('mgd.sch.todayGap') : gap > 0 ? t('mgd.sch.gap', { n: gap }) : t('mgd.sch.gapPast', { n: -gap });
    const n = counts.get(dateKey(sel)) ?? 0;
    const load = dlg.body.querySelector<HTMLElement>('[data-mgd-load]')!;
    setMarkup(load, n
      ? t('mgd.sch.loadVal', { n, next: n + 1 })
      : t('mgd.sch.loadZero'));
    const f = fsrsDate();
    const fsrs = dlg.body.querySelector<HTMLElement>('[data-mgd-fsrs]')!;
    fsrs.textContent = t('mgd.sch.fsrs', { date: cnDay(f) });
    fsrs.onclick = () => {
      selected = startOfDay(f.getTime());
      cursor = new Date(f);
      cursor.setDate(1);
      cursor.setHours(0, 0, 0, 0);
      renderCal();
      renderRight();
    };
  }

  dlg.body.querySelectorAll<HTMLElement>('[data-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = String(btn.dataset.jump ?? '1');
      const d = v === 'end'
        ? new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0, 8, 0, 0, 0)
        : addDays(new Date(), Number(v) || 1, 8);
      selected = startOfDay(d.getTime());
      cursor = new Date(d);
      cursor.setDate(1);
      cursor.setHours(0, 0, 0, 0);
      renderCal();
      renderRight();
    });
  });
  dlg.body.querySelector<HTMLElement>('[data-mgd-cal-prev]')?.addEventListener('click', () => {
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1);
    renderCal();
  });
  dlg.body.querySelector<HTMLElement>('[data-mgd-cal-next]')?.addEventListener('click', () => {
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
    renderCal();
  });

  async function save(): Promise<void> {
    const d = new Date(selected);
    d.setHours(8, 0, 0, 0);
    await opts.onSave(d.toISOString());
    dlg.close();
  }

  renderCal();
  renderRight();
}

/** s8 的「今天剩余 / 1 天 / 3 天」目标时间（测试可直接断言，不依赖 DOM） */
export function buryTargetOf(choice: BuryChoice, now = new Date(), custom?: Date): Date {
  if (choice === 'today') {
    const d = new Date(now);
    d.setHours(23, 59, 0, 0);
    return d;
  }
  if (choice === '3') return addDays(now, 3, 8);
  if (choice === 'custom' && custom) {
    const d = new Date(custom);
    d.setHours(8, 0, 0, 0);
    return d;
  }
  return addDays(now, 1, 8);
}
