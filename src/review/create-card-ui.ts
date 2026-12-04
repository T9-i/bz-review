/**
 * 创建面板（2026-12-02）：文字 / 媒体 / 图片遮挡三种卡型。
 *
 * 以前「创建」只有一个文本框，媒体卡与图片遮挡只能先去卡片管理器里改一张
 * 已有的卡——等于让用户先造一张错的卡再修。现在三种卡型在同一个面板里选：
 *   · 文字：照旧走统一制卡流程（选方式 → 出题 → 确认）；
 *   · 媒体：图片 / 音频 + 背面说明，不经过 AI，选完直接入库；
 *   · 图片遮挡：库内一张图 + 在图上拖出来的若干块区域，直接入库。
 *
 * 布局与交互按评审原型 prototypes/create-card.html：桌面居中弹窗、手机全屏，
 * 画布区域用百分比坐标（与复习时的渲染同一套）。
 */
import { FuzzySuggestModal, TFile, type App } from 'obsidian';
import { notice, notifyActionError } from '../core/notice';
import { uiModal } from '../core/ui/modal';
import { confirmDiscard } from '../core/flow-dialog';
import { allocZ } from '../core/z-order';
import { t } from '../i18n';
import { getReviewPlanApi, type ReviewAddSummary, type ReviewCardInput } from './reader-api';
import { AUDIO_EXT, IMAGE_EXT } from './media-ext';
import { regionAtPoint, regionAtViewport, type OcclRect } from './occl-layout';
import { addHappened, addSummaryText } from './add-flow-model';
import type { CardWizardSource } from './card-wizard';
import type { ReviewCard } from './data';
import {
  CREATE_KINDS,
  CREATE_KIND_STORAGE_KEY,
  createKindOf,
  createKindOfCard,
  manualBookTitle,
  manualCardKey,
  mediaCardKey,
  normalizeManualText,
  occlusionCardKey,
  type CreateKind,
} from './manual-card';

/** 静态样式字面量提成常量，避开 no-static-styles-assignment（值不变） */
const CSS_ZERO = '0%';


/** 创建面板与统一制卡流程的接线（避免 add-flow ↔ create-card-ui 循环依赖） */
export interface CreatePanelHost {
  deliver(sources: CardWizardSource[], opts?: { focusKey?: string }): void;
  /** 编辑文字卡：把改后的正文（和「我的想法」）交给统一制卡流程，确认后写回原卡 */
  deliverEdit?(card: ReviewCard, text: string, comment?: string): void;
  afterAdd(): Promise<void>;
  focusAfterAdd(key: string): Promise<void>;
}

interface OcclusionRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 色块四条边上的缩放把手；只做边，四角留给右上角的删除按钮 */
type RegionHandle = 'n' | 's' | 'e' | 'w';

const REGION_HANDLES: readonly RegionHandle[] = ['n', 's', 'e', 'w'];

/** 一次拖动：整块移动，或从某条边缩放。起点和原始矩形固定，避免多次取整累积漂移 */
interface RegionGesture {
  index: number;
  mode: 'move' | 'resize';
  handle: RegionHandle | null;
  startX: number;
  startY: number;
  origin: Rect;
  moved: boolean;
  box: HTMLElement;
}

/** 打开创建面板（add-flow 的 openCreateCardFlow 转调这里；传 edit 则改原卡）
 *
 *  intent 区分两个入口：'edit' 只改这张卡（下一步直达确认题面）；
 *  'regen' 是「重新生成」改原文的前置面板（文字卡下一步仍会选方式重出）。
 *  两者共用界面，但提示文案不能互串——在重新生成里写「请用重新生成」是死循环。 */
export function openCreateCardPanel(
  app: App,
  host: CreatePanelHost,
  edit?: ReviewCard,
  opts: { intent?: 'edit' | 'regen'; sourceUpdate?: boolean } = {},
): void {
  const regen = !!edit && opts.intent === 'regen';
  const sourceUpdate = !!edit && opts.sourceUpdate === true;
  /* 编辑：卡型跟着卡走，认不出来的一律按文字卡——绝不能用「上次新建用的卡型」，
     否则编辑一张划线卡会被塞进媒体/遮挡面板。 */
  const editKind = edit ? (createKindOfCard(edit) ?? 'text') : null;
  const oldRegions: OcclusionRegion[] = edit?.occlusion?.regions
    ? edit.occlusion.regions.map((r) => ({ ...r }))
    : [];
  const state = {
    kind: editKind ?? createKindOf(app.loadLocalStorage(CREATE_KIND_STORAGE_KEY)),
    images: edit?.media?.images ? [...edit.media.images] : [],
    audio: edit?.media?.audio ?? '',
    front: edit?.frontHint ?? '',
    back: edit?.text ?? '',
    image: edit?.occlusion?.image ?? '',
    /* 按来源更新遮挡卡：旧遮挡默认清空，由用户重画或点「还原原遮挡」 */
    regions: (sourceUpdate ? [] : oldRegions).map((r) => ({ ...r })) as OcclusionRegion[],
  };
  /* 关闭闸的比照基准：编辑/按来源更新都以「打开那一刻」的内容为准。
     按来源更新会故意清空旧遮挡，不能拿原卡的 regions 当基准，否则一开窗就被当成改过。 */
  const initial = {
    kind: state.kind,
    images: JSON.stringify(state.images),
    audio: state.audio,
    front: state.front,
    back: state.back,
    image: state.image,
    regions: JSON.stringify(state.regions),
    text: edit?.text ?? '',
    comment: String(edit?.comment ?? ''),
  };

  const body = createDiv({ cls: 'bzrv-create' });
  /** 触屏上「滑动看图」和「拖动画框」会抢同一个手势：默认浏览，显式切画框才画 */
  const coarse = isCoarsePointer();
  let drawMode = !coarse;
  /* ── 卡型段控件 ── */
  const modes = body.createDiv({ cls: 'bzrv-create-modes' });
  modes.setAttribute('role', 'tablist');
  const modeBtns = new Map<CreateKind, HTMLButtonElement>();
  const MODE_LABEL: Record<CreateKind, string> = {
    text: t('create.mode.text'),
    media: t('create.mode.media'),
    occl: t('create.mode.occl'),
  };
  for (const kind of CREATE_KINDS) {
    const btn = modes.createEl('button', { cls: 'bzrv-create-mode', text: MODE_LABEL[kind] });
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.addEventListener('click', () => selectKind(kind));
    modeBtns.set(kind, btn);
  }

  /* ── 文字 ── */
  const textPane = body.createDiv({ cls: 'bzrv-create-pane' });
  textPane.dataset.pane = 'text';
  textPane.createDiv({
    cls: 'bzrv-create-hint',
    text: edit
      ? (regen ? t('create.regenTextHint') : t('create.editTextHint'))
      : t('create.textHint'),
  });
  const area = textPane.createEl('textarea', { cls: 'bzrv-create-area' });
  area.rows = 8;
  area.placeholder = t('add.manualPlaceholder');
  area.value = edit?.text ?? '';

  /* 编辑态：想法只属于这张卡，顺手也能改；新建时没有这一栏。
     重新生成不写想法（它的交付只认原文），给了输入框就是白填。 */
  let commentInput: HTMLInputElement | null = null;
  if (edit && !regen) {
    const ideaField = textPane.createDiv({ cls: 'bzrv-create-field' });
    ideaField.createDiv({ cls: 'bzrv-create-label', text: t('create.editThought') });
    commentInput = ideaField.createEl('input', { cls: 'bzrv-create-input' });
    commentInput.type = 'text';
    commentInput.placeholder = t('create.editThoughtHint');
    commentInput.value = String(edit.comment ?? '');
  }

  /* ── 媒体 ── */
  const mediaPane = body.createDiv({ cls: 'bzrv-create-pane' });
  mediaPane.dataset.pane = 'media';
  mediaPane.createDiv({ cls: 'bzrv-create-hint', text: t('create.media.hint') });

  const imgField = mediaPane.createDiv({ cls: 'bzrv-create-field' });
  imgField.createDiv({ cls: 'bzrv-create-label', text: t('create.media.images') });
  const imgRow = imgField.createDiv({ cls: 'bzrv-create-thumbs' });
  const addImage = imgRow.createEl('button', { cls: 'bzrv-create-addmedia' });
  addImage.type = 'button';
  addImage.createSpan({ text: t('create.media.addImage') });
  addImage.addEventListener('click', () => {
    void pickVaultFile(app, 'image').then((path) => {
      if (!path) return;
      if (!state.images.includes(path)) state.images.push(path);
      paintImages();
    });
  });

  const audioField = mediaPane.createDiv({ cls: 'bzrv-create-field' });
  audioField.createDiv({ cls: 'bzrv-create-label', text: t('create.media.audio') });
  const audioRow = audioField.createDiv({ cls: 'bzrv-create-audio' });
  const addAudio = audioRow.createEl('button', { cls: 'bzrv-create-addaudio' });
  addAudio.type = 'button';
  addAudio.createSpan({ text: t('create.media.addAudio') });
  addAudio.addEventListener('click', () => {
    void pickVaultFile(app, 'audio').then((path) => {
      if (!path) return;
      state.audio = path;
      paintAudio();
    });
  });

  const frontField = mediaPane.createDiv({ cls: 'bzrv-create-field' });
  frontField.createDiv({ cls: 'bzrv-create-label', text: t('create.media.front') });
  const frontInput = frontField.createEl('input', { cls: 'bzrv-create-input' });
  frontInput.type = 'text';
  frontInput.placeholder = t('create.media.front');
  frontInput.value = state.front;
  frontInput.addEventListener('input', () => { state.front = frontInput.value; });

  const backField = mediaPane.createDiv({ cls: 'bzrv-create-field' });
  backField.createDiv({ cls: 'bzrv-create-label', text: t('create.media.back') });
  const backArea = backField.createEl('textarea', { cls: 'bzrv-create-area bzrv-create-area--sm' });
  backArea.rows = 3;
  backArea.placeholder = t('create.media.back');
  backArea.value = state.back;
  backArea.addEventListener('input', () => { state.back = backArea.value; });

  /* ── 图片遮挡 ── */
  const occlPane = body.createDiv({ cls: 'bzrv-create-pane' });
  occlPane.dataset.pane = 'occl';
  const occlTop = occlPane.createDiv({ cls: 'bzrv-create-occltop' });
  const pickImage = occlTop.createEl('button', { cls: 'bzrv-create-filebtn' });
  pickImage.type = 'button';
  const pickImageName = pickImage.createSpan({ text: t('create.occl.pick') });
  pickImageName.addClass('bzrv-create-filename');
  const addRegionBtn = occlTop.createEl('button', { cls: 'bzrv-create-filebtn' });
  addRegionBtn.type = 'button';
  addRegionBtn.createSpan({ text: t('create.occl.add') });
  /* 按来源更新：旧遮挡默认清空，这颗按钮把原来的位置整组找回来 */
  const restoreOcclBtn = occlTop.createEl('button', { cls: 'bzrv-create-filebtn bzrv-create-restoreoccl' });
  restoreOcclBtn.type = 'button';
  restoreOcclBtn.createSpan({ text: t('upd.restoreOccl', { n: oldRegions.length }) });
  restoreOcclBtn.hidden = !sourceUpdate || !oldRegions.length;
  restoreOcclBtn.addEventListener('click', () => {
    if (!oldRegions.length) return;
    state.regions = oldRegions.map((r) => ({ ...r }));
    paintRegions();
    paintRegList();
  });
  const modePick = occlTop.createDiv({ cls: 'bzrv-create-modepick' });
  modePick.setAttribute('role', 'group');
  modePick.createSpan({ cls: 'bzrv-sr-only', text: t('create.occl.mode') });
  const browseBtn = modePick.createEl('button', { cls: 'bzrv-create-filebtn bzrv-create-modebtn' });
  browseBtn.type = 'button';
  browseBtn.createSpan({ text: t('create.occl.browse') });
  const drawBtn = modePick.createEl('button', { cls: 'bzrv-create-filebtn bzrv-create-modebtn' });
  drawBtn.type = 'button';
  drawBtn.createSpan({ text: t('create.occl.draw') });
  /* 桌面端没有「滑动看图/拖动画框」抢手势的问题，浏览/画框这组切换不该出现；
     触屏才需要它（2026-12-04 用户反馈「桌面端这些都不应该存在」）。 */
  if (!coarse) modePick.remove();
  const hintEl = occlPane.createDiv({ cls: 'bzrv-create-hint' });

  const canvas = occlPane.createDiv({ cls: 'bzrv-create-canvas' });
  const canvasImg = canvas.createEl('img', { cls: 'bzrv-create-canvas-img' });
  canvas.createDiv({ cls: 'bzrv-create-canvas-grid' });
  const regionLayer = canvas.createDiv({ cls: 'bzrv-create-regions' });
  const regList = occlPane.createDiv({ cls: 'bzrv-create-reglist' });

  /** 画布可见窗口：滚动容器不是画布本身，默认块要按这个窗口算位置和大小 */
  function canvasRect(): DOMRect {
    return canvas.getBoundingClientRect();
  }

  function viewRect(): OcclRect {
    const scroller = canvas.closest('.bzrv-dialog-body');
    if (!scroller) return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const r = scroller.getBoundingClientRect();
    /* 工具条会吸顶盖住画布上沿，可见区从它的下边缘算起，新增块不会藏在按钮下面 */
    const bar = occlTop.getBoundingClientRect();
    const top = Math.min(r.top + r.height, Math.max(r.top, bar.bottom));
    return { left: r.left, top, width: r.width, height: Math.max(0, r.top + r.height - top) };
  }

  function syncDrawMode(): void {
    canvas.toggleClass('is-draw', drawMode);
    canvas.toggleClass('is-browse', !drawMode);
    browseBtn.toggleClass('is-on', !drawMode);
    drawBtn.toggleClass('is-on', drawMode);
    browseBtn.setAttribute('aria-pressed', String(!drawMode));
    drawBtn.setAttribute('aria-pressed', String(drawMode));
    hintEl.setText(t(drawMode ? (coarse ? 'create.occl.hintDrawTouch' : 'create.occl.hintDraw') : 'create.occl.hintBrowse'));
  }

  browseBtn.addEventListener('click', () => {
    if (!drawMode) return;
    drawMode = false;
    cancelDrawing();
    syncDrawMode();
  });
  drawBtn.addEventListener('click', () => {
    if (drawMode) return;
    drawMode = true;
    syncDrawMode();
  });

  /** 图上的色块：拖动整块移动，拖四边缩放；右上 × 删掉；点一下把光标送到提示输入框 */
  let gesture: RegionGesture | null = null;

  function paintRegions(): void {
    regionLayer.empty();
    state.regions.forEach((r, i) => {
      const box = regionLayer.createDiv({ cls: 'bzrv-create-region' });
      box.style.left = `${r.x}%`;
      box.style.top = `${r.y}%`;
      box.style.width = `${r.w}%`;
      box.style.height = `${r.h}%`;
      box.setAttribute('role', 'button');
      box.tabIndex = 0;
      box.createSpan({ cls: 'bzrv-sr-only', text: t('create.occl.regionLabel', { n: i + 1 }) });
      const num = box.createSpan({ cls: 'bzrv-create-region-no', text: String(i + 1) });
      num.setAttribute('aria-hidden', 'true');
      const label = r.label.trim();
      if (label) box.createSpan({ cls: 'bzrv-create-region-txt', text: label });
      const del = box.createEl('button', { cls: 'bzrv-create-region-x', text: '×' });
      del.type = 'button';
      del.createSpan({ cls: 'bzrv-sr-only', text: t('create.occl.remove') });
      del.addEventListener('pointerdown', (e) => e.stopPropagation());
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        state.regions.splice(i, 1);
        paintRegions();
        paintRegList();
      });
      /* 四边的缩放把手只给触屏：桌面端用鼠标画框/拖动就够精确，四个小圆点
         反而挡住内容（2026-12-04 用户反馈「桌面端这些都不应该存在」）。 */
      if (coarse) {
        for (const handle of REGION_HANDLES) {
          const grip = box.createSpan({ cls: `bzrv-create-region-handle is-${handle}` });
          grip.dataset.handle = handle;
          grip.setAttribute('aria-hidden', 'true');
        }
      }
      box.addEventListener('pointerdown', (e) => startRegionGesture(e, i, box));
      box.addEventListener('pointermove', (e) => moveRegionGesture(e, box));
      box.addEventListener('pointerup', (e) => endRegionGesture(e, box));
      box.addEventListener('pointercancel', () => cancelRegionGesture(box));
      box.addEventListener('keydown', (e) => {
        if ((e.target as HTMLElement).closest('.bzrv-create-region-x')) return;
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        focusRegionInput(i);
      });
      regionLayer.appendChild(box);
    });
    if (!state.regions.length) {
      regionLayer.createDiv({ cls: 'bzrv-create-regempty', text: t(coarse ? 'create.occl.empty' : 'create.occl.emptyMouse') });
    }
  }

  function startRegionGesture(e: PointerEvent, index: number, box: HTMLElement): void {
    if (gesture) return;
    if (e.button !== undefined && e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('.bzrv-create-region-x')) return;
    const region = state.regions[index];
    if (!region) return;
    const rawHandle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle;
    const handle = rawHandle === 'n' || rawHandle === 's' || rawHandle === 'e' || rawHandle === 'w'
      ? rawHandle
      : null;
    e.preventDefault();
    e.stopPropagation();
    const p = pctOf(e);
    try {
      box.setPointerCapture(e.pointerId);
    } catch {
      /* 指针已经失效时退化成一次点击，至少还能把光标送到输入框 */
      focusRegionInput(index);
      return;
    }
    gesture = {
      index,
      mode: handle ? 'resize' : 'move',
      handle,
      startX: p.x,
      startY: p.y,
      origin: { x: region.x, y: region.y, w: region.w, h: region.h },
      moved: false,
      box,
    };
    box.addClass('is-dragging');
  }

  function moveRegionGesture(e: PointerEvent, box: HTMLElement): void {
    if (!gesture || gesture.box !== box) return;
    const p = pctOf(e);
    const dx = p.x - gesture.startX;
    const dy = p.y - gesture.startY;
    if (Math.abs(dx) > 0.15 || Math.abs(dy) > 0.15) gesture.moved = true;
    applyRegionGesture(dx, dy);
  }

  /** 以按下时的矩形为基准重算，不拿上一帧继续加减，避免百分比反复取整后漂移 */
  function applyRegionGesture(dx: number, dy: number): void {
    if (!gesture) return;
    const region = state.regions[gesture.index];
    if (!region) return;
    const o = gesture.origin;
    /* 不设最小尺寸（2026-12-04 用户口径：色块不该有宽高限制），只守住画布边界 */
    const min = 0.5;
    let x = o.x;
    let y = o.y;
    let w = o.w;
    let h = o.h;
    if (gesture.mode === 'move') {
      x = clamp(o.x + dx, 0, Math.max(0, 100 - o.w));
      y = clamp(o.y + dy, 0, Math.max(0, 100 - o.h));
    } else if (gesture.handle === 'e') {
      w = clamp(o.w + dx, min, Math.max(min, 100 - o.x));
    } else if (gesture.handle === 'w') {
      x = clamp(o.x + dx, 0, Math.max(0, o.x + o.w - min));
      w = o.w + (o.x - x);
    } else if (gesture.handle === 's') {
      h = clamp(o.h + dy, min, Math.max(min, 100 - o.y));
    } else if (gesture.handle === 'n') {
      y = clamp(o.y + dy, 0, Math.max(0, o.y + o.h - min));
      h = o.h + (o.y - y);
    }
    region.x = round(x);
    region.y = round(y);
    region.w = round(w);
    region.h = round(h);
    gesture.box.style.left = `${region.x}%`;
    gesture.box.style.top = `${region.y}%`;
    gesture.box.style.width = `${region.w}%`;
    gesture.box.style.height = `${region.h}%`;
  }

  function endRegionGesture(e: PointerEvent, box: HTMLElement): void {
    if (!gesture || gesture.box !== box) return;
    const index = gesture.index;
    const moved = gesture.moved;
    try {
      box.releasePointerCapture(e.pointerId);
    } catch {
      /* 指针已经释放时忽略 */
    }
    box.removeClass('is-dragging');
    gesture = null;
    if (!moved) focusRegionInput(index);
  }

  function cancelRegionGesture(box: HTMLElement): void {
    if (!gesture || gesture.box !== box) return;
    box.removeClass('is-dragging');
    gesture = null;
  }

  function focusRegionInput(index: number, onlyIfVisible = false): void {
    const input = regList.querySelectorAll<HTMLInputElement>('input')[index];
    if (!input) return;
    if (onlyIfVisible) {
      /* 刚加完块时提示框在长图下方好几屏：不把用户从图上拽走，想填再自己滚过去 */
      const view = viewRect();
      const r = input.getBoundingClientRect();
      if (r.bottom < view.top || r.top > view.top + view.height) return;
    }
    input.focus({ preventScroll: onlyIfVisible });
    input.select();
  }

  function paintRegList(): void {
    regList.empty();
    if (!state.regions.length) return;
    regList.createDiv({ cls: 'bzrv-create-reglist-head', text: t('create.occl.regionsN', { n: state.regions.length }) });
    state.regions.forEach((r, i) => {
      const row = regList.createDiv({ cls: 'bzrv-create-regrow' });
      row.createSpan({ cls: 'bzrv-create-regno', text: String(i + 1) });
      const input = row.createEl('input', { cls: 'bzrv-create-reginput' });
      input.type = 'text';
      input.value = r.label;
      input.placeholder = t('create.occl.labelPlaceholder');
      input.addEventListener('input', () => {
        r.label = input.value;
        paintRegions();
      });
      const rm = row.createEl('button', { cls: 'bzrv-create-regx', text: '✕' });
      rm.type = 'button';
      rm.createSpan({ cls: 'bzrv-sr-only', text: t('create.occl.remove') });
      rm.addEventListener('click', () => {
        state.regions.splice(i, 1);
        paintRegions();
        paintRegList();
      });
      regList.appendChild(row);
    });
  }

  function paintImages(): void {
    imgRow.querySelectorAll('.bzrv-create-thumb').forEach((n) => n.remove());
    state.images.forEach((path, i) => {
      const thumb = createDiv({ cls: 'bzrv-create-thumb' });
      const img = createEl('img');
      img.src = resourceUrl(app, path);
      img.alt = path;
      thumb.appendChild(img);
      const rm = createEl('button', { cls: 'bzrv-create-thumb-x', text: '×' });
      rm.type = 'button';
      rm.createSpan({ cls: 'bzrv-sr-only', text: t('create.media.removeImage') });
      rm.addEventListener('click', () => {
        state.images.splice(i, 1);
        paintImages();
      });
      thumb.appendChild(rm);
      imgRow.insertBefore(thumb, addImage);
    });
    addImage.toggleClass('is-empty', state.images.length === 0);
  }

  function paintAudio(): void {
    audioRow.querySelectorAll('.bzrv-create-audioval').forEach((n) => n.remove());
    addAudio.toggleClass('is-on', !!state.audio);
    if (!state.audio) return;
    const row = createDiv({ cls: 'bzrv-create-audioval' });
    row.createSpan({ cls: 'bzrv-create-audioname', text: state.audio.split('/').pop() || state.audio });
    const rm = createEl('button', { cls: 'bzrv-create-regx', text: '✕' });
    rm.type = 'button';
    rm.createSpan({ cls: 'bzrv-sr-only', text: t('create.media.removeAudio') });
    rm.addEventListener('click', () => {
      state.audio = '';
      paintAudio();
    });
    row.appendChild(rm);
    audioRow.insertBefore(row, addAudio);
  }

  function paintImage(): void {
    if (!state.image) {
      canvasImg.removeAttribute('src');
      canvas.toggleClass('is-empty', true);
      pickImageName.textContent = t('create.occl.pick');
      return;
    }
    canvasImg.src = resourceUrl(app, state.image);
    canvas.toggleClass('is-empty', false);
    pickImageName.textContent = state.image.split('/').pop() || state.image;
  }

  pickImage.addEventListener('click', () => {
    void pickVaultFile(app, 'image').then((path) => {
      if (!path) return;
      state.image = path;
      paintImage();
    });
  });

  addRegionBtn.addEventListener('click', () => {
    if (!state.image) {
      notice(t('create.occl.needImage'), 'info');
      return;
    }
    /* 桌面端：不给「中间一个默认色块」，直接进画框态，让用户拖多大就是多大
       （2026-12-04 用户口径）。触屏拖不准，仍按可见范围给一块可拖动的默认块。 */
    if (!coarse) {
      if (!drawMode) {
        drawMode = true;
        syncDrawMode();
      }
      return;
    }
    /* 落在当前看到的中心：长图滚到哪，加出来的块就在哪，不会跑到屏幕外。
       同屏连点三次以内各错开 12px（换算成整图百分比），既看得出加过，又不偏离中心。 */
    const box = regionAtViewport(canvasRect(), viewRect());
    const cr = canvasRect();
    const n = state.regions.length % 3;
    const stepX = (12 / Math.max(1, cr.width)) * 100;
    const stepY = (12 / Math.max(1, cr.height)) * 100;
    box.x = clamp(box.x + n * stepX, 0, 100 - box.w);
    box.y = clamp(box.y + n * stepY, 0, 100 - box.h);
    addRegion(box, !coarse);
  });

  /* 拖动画框：坐标是相对图片的百分比，与复习时的覆盖层同一套 */
  let drawing: { x0: number; y0: number; rubber: HTMLElement } | null = null;

  function cancelDrawing(): void {
    drawing?.rubber.remove();
    drawing = null;
  }

  const pctOf = (e: PointerEvent): { x: number; y: number } => {
    const box = canvas.getBoundingClientRect();
    return {
      x: clamp(((e.clientX - box.left) / Math.max(1, box.width)) * 100, 0, 100),
      y: clamp(((e.clientY - box.top) / Math.max(1, box.height)) * 100, 0, 100),
    };
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!state.image) return;
    if (e.button !== undefined && e.button !== 0) return;
    /* 浏览模式：不拦手势，留给浏览器上下滚图；点按也不再加遮挡 */
    if (!drawMode) return;
    if ((e.target as HTMLElement).closest('.bzrv-create-region')) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const p = pctOf(e);
    const rubber = createDiv({ cls: 'bzrv-create-rubber' });
    rubber.style.left = `${p.x}%`;
    rubber.style.top = `${p.y}%`;
    rubber.style.width = CSS_ZERO;
    rubber.style.height = CSS_ZERO;
    canvas.appendChild(rubber);
    drawing = { x0: p.x, y0: p.y, rubber };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pctOf(e);
    drawRubber(drawing.rubber, drawing.x0, drawing.y0, p.x, p.y);
  });
  const finishDraw = (e: PointerEvent): void => {
    if (!drawing) return;
    const p = pctOf(e);
    const rect = rubberRect(drawing.x0, drawing.y0, p.x, p.y);
    drawing.rubber.remove();
    drawing = null;
    if (rect.w < 2 || rect.h < 2) {
      /* 触屏画框模式下点一下：在手指位置给一个当前可见范围大小的框。
         桌面端点一下不算「画框」——不能凭空放一个默认色块，忽略即可。 */
      if (coarse) addRegion(regionAtPoint(canvasRect(), viewRect(), p.x, p.y), !coarse);
      return;
    }
    addRegion(rect, !coarse);
  };
  canvas.addEventListener('pointerup', (e) => finishDraw(e));
  canvas.addEventListener('pointercancel', () => {
    drawing?.rubber.remove();
    drawing = null;
  });

  function addRegion(rect: Rect & { label?: string }, focusLabel: boolean): void {
    state.regions.push({
      x: round(rect.x), y: round(rect.y), w: round(rect.w), h: round(rect.h), label: rect.label ?? '',
    });
    paintRegions();
    paintRegList();
    if (focusLabel) focusRegionInput(state.regions.length - 1, true);
  }

  /* ── 弹窗与底部 ── */
  /** 关窗前的内容检测：新建时只要动过任何一栏就二次确认；编辑原卡也按「是否改过」判断，
      不能因为带 edit 就把未保存的修改直接丢掉（2026-12-04：机制要覆盖所有 Review 输入窗口）。 */
  const hasDraft = (): boolean => {
    if (edit) {
      return state.kind !== initial.kind
        || JSON.stringify(state.images) !== initial.images
        || state.audio !== initial.audio
        || state.front !== initial.front
        || state.back !== initial.back
        || state.image !== initial.image
        || JSON.stringify(state.regions) !== initial.regions
        || area.value !== initial.text
        || (commentInput?.value ?? '') !== initial.comment;
    }
    if (state.kind === 'media') {
      return !!(state.images.length || state.audio || state.front.trim() || state.back.trim());
    }
    if (state.kind === 'occl') return !!(state.image || state.regions.length);
    return !!area.value.trim();
  };
  const modal = uiModal({
    title: sourceUpdate ? t('upd.title') : edit ? t('create.editTitle') : t('add.createCard'),
    head: true,
    content: body,
    size: 'lg',
    className: 'bzrv-create-card-modal',
    requestClose: () => {
      if (!hasDraft()) modal.close();
      else confirmDiscard(() => modal.close());
    },
  });
  const actions = modal.popup.createDiv({ cls: 'bzrv-edit-actions bzrv-create-actions' });
  const noteEl = actions.createSpan({ cls: 'bzrv-create-note' });
  const cancel = actions.createEl('button', { cls: 'bzrv-btn', text: t('common.cancel') });
  cancel.onclick = () => modal.close();
  const ok = actions.createEl('button', { cls: 'bzrv-btn bzrv-btn--primary', text: t('wiz.next') });

  function selectKind(kind: CreateKind, remember = true): void {
    state.kind = createKindOf(kind);
    if (remember && !edit) app.saveLocalStorage(CREATE_KIND_STORAGE_KEY, state.kind);
    modeBtns.forEach((btn, k) => btn.toggleClass('is-on', k === state.kind));
    [textPane, mediaPane, occlPane].forEach((pane) => {
      pane.toggleClass('is-on', pane.dataset.pane === state.kind);
    });
    const direct = state.kind !== 'text';
    noteEl.textContent = edit
      ? (direct
        ? t('create.editHint')
        : (regen ? t('create.regenKeep') : t('create.editKeep')))
      : (direct ? t('create.direct') : '');
    ok.textContent = direct
      ? (edit ? t('create.saveEdit') : t('add.add'))
      : t('wiz.next');

    if (state.kind === 'occl' && !state.image) paintImage();
    if (state.kind === 'text') {
      window.setTimeout(() => area.focus(), 0);
    } else {
      ok.disabled = false;
    }
  }

  ok.addEventListener('click', () => {
    if (state.kind === 'text') submitText();
    else if (state.kind === 'media') submitMedia();
    else submitOcclusion();
  });

  /** 文字卡：仍走统一制卡流程（选方式 → 出题 → 确认），这里只做查重与交付 */
  function submitText(): void {
    const r = normalizeManualText(area.value);
    if (r.error) {
      notice(r.error, 'info');
      return;
    }
    if (edit) {
      modal.close();
      host.deliverEdit?.(edit, r.text, commentInput?.value.trim() ?? String(edit.comment ?? ''));
      return;
    }
    const key = manualCardKey(r.text);
    modal.close();
    void (async () => {
      const api = getReviewPlanApi();
      if (api) {
        try {
          const rows = await api.statusOf([key]);
          if (rows.some((row) => row.planned)) {
            notice(t('add.alreadyIn'), 'info');
            return;
          }
        } catch {
          /* 查重读盘失败不挡路：入库时 addCards 还会再拦一次 */
        }
      }
      host.deliver([{ key, bookTitle: manualBookTitle(), text: r.text }], { focusKey: key });
    })();
  }

  /** 媒体卡：图片 / 音频 + 背面说明；不经 AI，直接入库 */
  function submitMedia(): void {
    if (!state.images.length && !state.audio) {
      notice(t('create.media.needMedia'), 'info');
      return;
    }
    const back = state.back.trim();
    if (!back) {
      notice(t('create.media.backRequired'), 'info');
      backArea.focus();
      return;
    }
    const media = { images: state.images.slice(), audio: state.audio || undefined };
    if (edit) {
      void commitEdit({
        text: back,
        mode: 'media',
        media,
        displayTitle: state.front.trim() || fileNameOf(media.images?.[0] ?? '') || undefined,
        frontHint: state.front.trim() || undefined,
        occlusion: undefined,
        qa: undefined,
        cloze: undefined,
      });
      return;
    }
    const key = mediaCardKey(media, back);
    const input: ReviewCardInput = {
      key,
      bookTitle: manualBookTitle(),
      text: back,
      mode: 'media',
      media,
      displayTitle: state.front.trim() || fileNameOf(media.images?.[0] ?? '') || undefined,
      frontHint: state.front.trim() || undefined,
    };
    void commit(input, key);
  }

  /** 图片遮挡：图 + 区域；正文为空（卡的内容就是图） */
  function submitOcclusion(): void {
    if (!state.image) {
      notice(t('create.occl.needImage'), 'info');
      return;
    }
    const regions = state.regions
      .filter((r) => r.w > 0 && r.h > 0)
      .map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h, label: r.label.trim() }));
    if (!regions.length) {
      notice(t('create.occl.needRegion'), 'info');
      return;
    }
    const occlusion = { image: state.image, regions };
    if (edit) {
      void commitEdit({
        text: '',
        mode: 'occlusion',
        occlusion,
        displayTitle: fileNameOf(state.image),
        media: undefined,
        frontHint: undefined,
        qa: undefined,
        cloze: undefined,
      });
      return;
    }
    const key = occlusionCardKey(occlusion);
    const input: ReviewCardInput = {
      key,
      bookTitle: manualBookTitle(),
      text: '',
      mode: 'occlusion',
      occlusion,
      displayTitle: fileNameOf(state.image),
    };
    void commit(input, key);
  }

  async function commit(input: ReviewCardInput, key: string): Promise<void> {
    const api = getReviewPlanApi();
    if (!api) {
      notice(t('add.moduleNotReady'), 'warning');
      return;
    }
    try {
      const rows = await api.statusOf([key]);
      if (rows.some((row) => row.planned)) {
        notice(t('add.alreadyIn'), 'info');
        return;
      }
    } catch {
      /* 查重失败不挡路 */
    }
    let res: ReviewAddSummary;
    try {
      res = await api.addCards([input]);
    } catch (e) {
      notifyActionError(e, t('add.createCard'));
      return;
    }
    if (addHappened(res)) {
      modal.close();
      notice(addSummaryText(res), 'success');
      void host.afterAdd();
      void host.focusAfterAdd(key);
      return;
    }
    if (res.overLimitMessage) {
      notice(res.overLimitMessage, 'warning');
      return;
    }
    notice(addSummaryText(res), 'info');
  }

  /** 编辑媒体 / 遮挡卡：原地写回，排期与复习历史不动 */
  async function commitEdit(patch: Partial<ReviewCard>): Promise<void> {
    if (!edit) return;
    const api = getReviewPlanApi();
    if (!api) {
      notice(t('add.moduleNotReady'), 'warning');
      return;
    }
    let ok = false;
    try {
      ok = await api.updateCard(edit.key, patch);
    } catch (e) {
      notifyActionError(e, t('create.editTitle'));
      return;
    }
    if (!ok) {
      notice(t('create.saveFailed'), 'warning');
      return;
    }
    modal.close();
    notice(t('create.saved'), 'success');
    void host.afterAdd();
    void host.focusAfterAdd(edit.key);
  }

  if (edit) modes.remove();
  syncDrawMode();
  selectKind(state.kind, false);
  paintImages();
  paintAudio();
  paintImage();
  paintRegions();
}

/* ================= 工具 ================= */

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** 触摸优先的设备：手机上默认浏览模式，不把上下滑动当画框 */
function isCoarsePointer(): boolean {
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

/** 库内路径 → 不带扩展名的文件名（媒体 / 遮挡卡的列表标题用它，别都叫「手动创建」） */
function fileNameOf(path: string): string {
  const raw = String(path ?? '').trim();
  if (!raw) return '';
  return (raw.split('/').pop() || raw).replace(/\.[^.]+$/, '');
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function rubberRect(x0: number, y0: number, x1: number, y1: number): Rect {
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  };
}

function drawRubber(el: HTMLElement, x0: number, y0: number, x1: number, y1: number): void {
  const r = rubberRect(x0, y0, x1, y1);
  el.style.left = `${r.x}%`;
  el.style.top = `${r.y}%`;
  el.style.width = `${r.w}%`;
  el.style.height = `${r.h}%`;
}

/** 库内路径 → 可显示的 URL（图片/音频都能用） */
function resourceUrl(app: App, path: string): string {
  try {
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return '';
    return app.vault.getResourcePath(file);
  } catch {
    return '';
  }
}

/**
 * 库内文件选择：直接用 Obsidian 原生模糊搜索弹窗，搜索框、键盘上下选择、
 * 回车确认都由宿主提供；只把候选集限制在图片 / 音频两类。
 */
class VaultFilePicker extends FuzzySuggestModal<TFile> {
  private readonly files: TFile[];
  private readonly onPick: (path: string | null) => void;
  private picked = false;

  constructor(app: App, files: TFile[], onPick: (path: string | null) => void) {
    super(app);
    this.files = files;
    this.onPick = onPick;
    this.setPlaceholder(t('create.media.pickTitle'));
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  onChooseItem(file: TFile): void {
    this.picked = true;
    this.onPick(file.path);
  }

  open(): void {
    super.open();
    /* 创建面板是插件自己的高 z-index 遮罩，原生弹窗默认 50 会被压在下面；
       等宿主挂完容器再复用同一套动态层号，把后打开的原生搜索框抬到创建面板之上 */
    window.setTimeout(() => {
      this.containerEl.style.zIndex = String(allocZ());
    }, 0);
  }

  onClose(): void {
    super.onClose();
    /* 宿主先 close 再回调 onChooseItem 时，同步 resolve(null) 会把已选结果吞掉；
       延后一拍，让选中路径先落袋，真正的取消也能正常返回 */
    window.setTimeout(() => {
      if (!this.picked) this.onPick(null);
    }, 0);
  }
}

function pickVaultFile(app: App, kind: 'image' | 'audio'): Promise<string | null> {
  const ext = kind === 'image' ? IMAGE_EXT : AUDIO_EXT;
  let files: TFile[] = [];
  try {
    files = app.vault.getFiles()
      .filter((f) => ext.test(f.path))
      .sort((a, b) => a.path.localeCompare(b.path));
  } catch {
    files = [];
  }
  if (!files.length) {
    notice(t('create.pickEmpty'), 'info');
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: string | null): void => {
      if (done) return;
      done = true;
      resolve(value);
    };
    new VaultFilePicker(app, files, finish).open();
  });
}
