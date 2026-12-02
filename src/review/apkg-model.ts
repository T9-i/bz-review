/* ============================================================
 * bz · .apkg 数据 → bz 卡片（review/apkg-model.ts）
 *
 * 读包层交出 SQLite 字节与媒体索引；这里做三件事：
 *   1. 把 Anki 的 notes/cards/notetypes/decks 翻成统一的 ApkgNote；
 *   2. 从字段 HTML 里分离「原图」与「MarginNote 遮罩 svg」，把 svg 的矩形/
 *      路径外接框换算成百分比区域；
 *   3. 按用户选择生成 bz 卡片：图文/纯图/抽认/挖空/遮挡，并附上可选排期。
 *
 * 纯逻辑（不碰 Obsidian），文件读写留给 anki-import.ts；单测可直接喂 fixture。
 * ============================================================ */
import type { ImportedSchedule, ReviewCard, ReviewHistoryEntry } from './data';
import type { ApkgPackage } from './apkg-package';
import { readApkgMedia } from './apkg-package';
import { readSqliteTables, type SqlRow, type SqlValue } from './apkg-sqlite';
import { protoVarint } from './apkg-proto';
import {
  baseName,
  clozeTokens,
  fnv1a,
  htmlToText,
  renderCloze,
} from './anki-cards';
import { t } from '../i18n/strings';

/* ---------------- 类型 ---------------- */

export interface ApkgMaskRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

export interface ApkgImage {
  /** 卡片 HTML 里的文件名（basename） */
  name: string;
  /** 同一字段里配对的遮罩 svg；没有就是 undefined */
  svgName?: string;
  masks: ApkgMaskRegion[];
  /** 路径/多边形只能按外接矩形近似的区域数 */
  approx: number;
  /** svg 存在但里面没有形状 */
  emptySvg: boolean;
}

export interface ApkgCardInfo {
  cid: number;
  did: number;
  ord: number;
  type: number;
  queue: number;
  due: number;
  ivl: number;
  factor: number;
  reps: number;
  lapses: number;
  left: number;
}

export interface ApkgRevlog {
  id: number;
  cid: number;
  ease: number;
  ivl: number;
  factor: number;
}

export interface ApkgNote {
  id: number;
  guid: string;
  mid: number;
  notetype: string;
  notetypeKind: number;
  fieldNames: string[];
  fields: string[];
  deckId: number;
  deckName: string;
  tags: string[];
  cards: ApkgCardInfo[];
  images: ApkgImage[];
  audioRefs: string[];
  text: string;
  hasMasks: boolean;
  emptySvg: number;
}

export interface ApkgDeck {
  id: number;
  name: string;
  count: number;
}

export interface ApkgStats {
  decks: number;
  notes: number;
  cards: number;
  mediaFiles: number;
  images: number;
  audios: number;
  svgs: number;
  emptySvg: number;
  refs: number;
  maskImages: number;
  maskRegions: number;
  approxRegions: number;
  scheduledCards: number;
  overdue: number;
  today: number;
  future: number;
  history: number;
}

export interface ApkgCollection {
  crt: number;
  notes: ApkgNote[];
  decks: ApkgDeck[];
  revlog: ApkgRevlog[];
  stats: ApkgStats;
}

export interface ParsedApkgCard {
  card: ReviewCard;
  syntax: 'qa' | 'cloze' | 'media' | 'occlusion';
  mediaRefs: string[];
  schedule?: ImportedSchedule;
}

export interface ApkgBuildOptions {
  keepMasks: boolean;
  keepProgress: boolean;
  now?: number;
}

/* ---------------- 小工具 ---------------- */

function str(v: SqlValue | undefined): string {
  return v == null ? '' : String(v);
}

function num(v: SqlValue | undefined): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, '').toLowerCase();
}

function isSvg(name: string): boolean {
  return /\.svg$/i.test(name);
}

function isAudio(name: string): boolean {
  return /\.(mp3|wav|ogg|m4a|aac|flac|webm|opus)$/i.test(name);
}

function clampPct(n: number): number {
  return Math.max(0, Math.min(100, n));
}

function rowNumber(v: SqlValue | undefined): number {
  return num(v);
}

/* ---------------- 遮罩 SVG 解析 ---------------- */

interface SvgSize {
  x: number;
  y: number;
  w: number;
  h: number;
}

function numberList(raw: string): number[] {
  return (raw.match(/[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g) ?? [])
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

function attr(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
}

function svgSize(svg: string): SvgSize | null {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const vb = numberList(attr(root, 'viewBox'));
  if (vb.length >= 4 && vb[2] > 0 && vb[3] > 0) {
    return { x: vb[0], y: vb[1], w: vb[2], h: vb[3] };
  }
  const w = Number.parseFloat(attr(root, 'width'));
  const h = Number.parseFloat(attr(root, 'height'));
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return { x: 0, y: 0, w, h };
  }
  return null;
}

function regionFromBox(
  box: { x: number; y: number; w: number; h: number },
  size: SvgSize,
): ApkgMaskRegion | null {
  const x = ((box.x - size.x) / size.w) * 100;
  const y = ((box.y - size.y) / size.h) * 100;
  const w = (box.w / size.w) * 100;
  const h = (box.h / size.h) * 100;
  if (![x, y, w, h].every(Number.isFinite) || w <= 0.2 || h <= 0.2) return null;
  /* 整图背景（MarginNote 偶尔带一层白底）不算遮挡区域 */
  if (w >= 99 && h >= 99) return null;
  const left = clampPct(x);
  const top = clampPct(y);
  const right = clampPct(x + w);
  const bottom = clampPct(y + h);
  const cw = right - left;
  const ch = bottom - top;
  if (cw <= 0.2 || ch <= 0.2) return null;
  return { x: left, y: top, w: cw, h: ch, label: '' };
}

/** path 的外接矩形（含控制点，只能算近似；相对命令会累积当前点）。 */
function pathBox(d: string): { x: number; y: number; w: number; h: number } | null {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return null;
  let i = 0;
  let cmd = '';
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (px: number, py: number): void => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  };
  const arity: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

  while (i < tokens.length) {
    const token = tokens[i];
    if (/^[a-zA-Z]$/.test(token)) {
      cmd = token;
      i += 1;
      if (cmd.toUpperCase() === 'Z') {
        x = sx;
        y = sy;
        add(x, y);
      }
      continue;
    }
    if (!cmd) break;
    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;
    const n = arity[upper];
    if (n === undefined) break;
    if (n === 0) {
      cmd = '';
      continue;
    }
    if (i + n > tokens.length) break;
    const v = tokens.slice(i, i + n).map(Number);
    i += n;
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    if (upper === 'M') {
      x = ox + v[0];
      y = oy + v[1];
      sx = x;
      sy = y;
      add(x, y);
      cmd = rel ? 'l' : 'L';
    } else if (upper === 'L') {
      x = ox + v[0];
      y = oy + v[1];
      add(x, y);
    } else if (upper === 'H') {
      x = ox + v[0];
      add(x, y);
    } else if (upper === 'V') {
      y = oy + v[0];
      add(x, y);
    } else if (upper === 'C') {
      add(ox + v[0], oy + v[1]);
      add(ox + v[2], oy + v[3]);
      x = ox + v[4];
      y = oy + v[5];
      add(x, y);
    } else if (upper === 'S' || upper === 'Q') {
      add(ox + v[0], oy + v[1]);
      x = ox + v[2];
      y = oy + v[3];
      add(x, y);
    } else if (upper === 'T') {
      x = ox + v[0];
      y = oy + v[1];
      add(x, y);
    } else if (upper === 'A') {
      x = ox + v[5];
      y = oy + v[6];
      add(x, y);
    }
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export interface SvgMaskResult {
  regions: ApkgMaskRegion[];
  approx: number;
  /** svg 里一个可用形状都没有 */
  empty: boolean;
}

/**
 * 从 MarginNote / Anki 图片遮挡的 svg 里还原区域。
 *
 * 支持 rect / circle / ellipse / polygon / polyline / path。rect 精确；path 与
 * polyline 只能取外接矩形，`approx` 会把这个数报给用户，别假装是原样。
 * 没有 width/height/viewBox 的 svg 无法换算百分比，按空 svg 处理。
 */
export function parseSvgMasks(svg: string): SvgMaskResult {
  const size = svgSize(svg);
  if (!size) return { regions: [], approx: 0, empty: true };
  const regions: ApkgMaskRegion[] = [];
  let approx = 0;
  let shapes = 0;

  const push = (tag: string, box: { x: number; y: number; w: number; h: number } | null, approximate: boolean): void => {
    if (/\b(opacity\s*=\s*["']?0(?:\.0+)?["']?|display\s*:\s*none|visibility\s*:\s*hidden)/i.test(tag)) return;
    if (!box) return;
    const region = regionFromBox(box, size);
    if (!region) return;
    shapes += 1;
    if (approximate) approx += 1;
    regions.push(region);
  };

  for (const m of svg.matchAll(/<rect\b[^>]*>/gi)) {
    const tag = m[0];
    if (/\bfill\s*=\s*["']none["']/i.test(tag) && !/\bstroke\s*=\s*["'](?!none)/i.test(tag)) continue;
    const x = Number.parseFloat(attr(tag, 'x') || '0');
    const y = Number.parseFloat(attr(tag, 'y') || '0');
    const w = Number.parseFloat(attr(tag, 'width'));
    const h = Number.parseFloat(attr(tag, 'height'));
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    push(tag, { x, y, w, h }, /\btransform\s*=/i.test(tag));
  }

  for (const m of svg.matchAll(/<circle\b[^>]*>/gi)) {
    const tag = m[0];
    const cx = Number.parseFloat(attr(tag, 'cx') || '0');
    const cy = Number.parseFloat(attr(tag, 'cy') || '0');
    const r = Number.parseFloat(attr(tag, 'r'));
    if (![cx, cy, r].every(Number.isFinite) || r <= 0) continue;
    push(tag, { x: cx - r, y: cy - r, w: r * 2, h: r * 2 }, /\btransform\s*=/i.test(tag));
  }

  for (const m of svg.matchAll(/<ellipse\b[^>]*>/gi)) {
    const tag = m[0];
    const cx = Number.parseFloat(attr(tag, 'cx') || '0');
    const cy = Number.parseFloat(attr(tag, 'cy') || '0');
    const rx = Number.parseFloat(attr(tag, 'rx'));
    const ry = Number.parseFloat(attr(tag, 'ry'));
    if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) continue;
    push(tag, { x: cx - rx, y: cy - ry, w: rx * 2, h: ry * 2 }, /\btransform\s*=/i.test(tag));
  }

  for (const m of svg.matchAll(/<(polygon|polyline)\b[^>]*>/gi)) {
    const tag = m[0];
    const points = numberList(attr(tag, 'points'));
    if (points.length < 4) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i + 1 < points.length; i += 2) {
      minX = Math.min(minX, points[i]);
      minY = Math.min(minY, points[i + 1]);
      maxX = Math.max(maxX, points[i]);
      maxY = Math.max(maxY, points[i + 1]);
    }
    push(tag, { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, true);
  }

  for (const m of svg.matchAll(/<path\b[^>]*>/gi)) {
    const tag = m[0];
    const box = pathBox(attr(tag, 'd'));
    push(tag, box, true);
  }

  return { regions, approx, empty: shapes === 0 };
}

/* ---------------- 字段 HTML → 图片/音频 ---------------- */

interface RawImageRef {
  name: string;
  field: number;
  order: number;
}

interface FieldMedia {
  images: ApkgImage[];
  audioRefs: string[];
  /** 字段里出现但没配到原图的 svg（空壳/多余） */
  looseSvg: string[];
  emptySvg: number;
}

function collectFieldMedia(fields: readonly string[]): FieldMedia {
  const raster: RawImageRef[] = [];
  const svgs: RawImageRef[] = [];
  const audio: string[] = [];
  let order = 0;
  fields.forEach((raw, field) => {
    const html = String(raw ?? '');
    for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
      const tag = m[0];
      const src = attr(tag, 'src');
      const name = baseName(src);
      if (!name) continue;
      if (isSvg(name)) svgs.push({ name, field, order });
      else raster.push({ name, field, order });
      order += 1;
    }
    for (const m of html.matchAll(/\[sound:([^\]]+)\]/gi)) {
      const name = baseName(m[1]);
      if (name && !audio.includes(name)) audio.push(name);
    }
  });

  const usedSvg = new Set<string>();
  const images: ApkgImage[] = raster.map((ref) => {
    const sameField = svgs.filter((s) => !usedSvg.has(`${s.field}:${s.name}`) && s.field === ref.field);
    const sameStem = sameField.find((s) => stripExt(s.name) === stripExt(ref.name));
    const next = sameField.find((s) => s.order > ref.order);
    const pair = sameStem ?? next;
    if (pair) usedSvg.add(`${pair.field}:${pair.name}`);
    return { name: ref.name, svgName: pair?.name, masks: [], approx: 0, emptySvg: false };
  });

  const looseSvg: string[] = [];
  for (const s of svgs) {
    if (!usedSvg.has(`${s.field}:${s.name}`) && !looseSvg.includes(s.name)) looseSvg.push(s.name);
  }
  return { images, audioRefs: audio, looseSvg, emptySvg: 0 };
}

/* ---------------- 读 SQLite → ApkgCollection ---------------- */

interface NotetypeInfo {
  id: number;
  name: string;
  kind: number;
  fields: string[];
}

function readNotetypes(tables: Record<string, SqlRow[]>, modelsRaw: string): Map<number, NotetypeInfo> {
  const out = new Map<number, NotetypeInfo>();
  const oldModels = parseJsonObject(modelsRaw);
  for (const [key, value] of Object.entries(oldModels)) {
    const m = value as Record<string, unknown>;
    const id = num(m.id as SqlValue) || Number(key);
    const flds = Array.isArray(m.flds) ? (m.flds as Array<Record<string, unknown>>) : [];
    const ordered = flds
      .map((f, i) => ({ name: str(f.name as SqlValue), ord: num(f.ord as SqlValue) || i }))
      .sort((a, b) => a.ord - b.ord)
      .map((f) => f.name)
      .filter(Boolean);
    if (id) {
      out.set(id, {
        id,
        name: str(m.name as SqlValue) || `#${id}`,
        kind: num(m.type as SqlValue) === 1 ? 1 : 0,
        fields: ordered,
      });
    }
  }

  const rows = tables.notetypes ?? [];
  const fieldRows = tables.fields ?? [];
  for (const row of rows) {
    const id = rowNumber(row.id);
    if (!id) continue;
    const cfg = row.config instanceof Uint8Array ? row.config : new Uint8Array();
    const kind = protoVarint(cfg, 1) ?? 0;
    const fields = fieldRows
      .filter((f) => rowNumber(f.ntid) === id)
      .map((f) => ({ ord: rowNumber(f.ord), name: str(f.name) }))
      .sort((a, b) => a.ord - b.ord)
      .map((f) => f.name)
      .filter(Boolean);
    out.set(id, {
      id,
      name: str(row.name) || `#${id}`,
      kind,
      fields: fields.length ? fields : out.get(id)?.fields ?? [],
    });
  }
  return out;
}

function readDecks(tables: Record<string, SqlRow[]>, decksRaw: string): Map<number, string> {
  const out = new Map<number, string>();
  const oldDecks = parseJsonObject(decksRaw);
  for (const [key, value] of Object.entries(oldDecks)) {
    const d = value as Record<string, unknown>;
    const id = num(d.id as SqlValue) || Number(key);
    const name = str(d.name as SqlValue);
    if (id && name) out.set(id, name);
  }
  for (const row of tables.decks ?? []) {
    const id = rowNumber(row.id);
    const name = str(row.name).split('\u001f').join('::');
    if (id && name) out.set(id, name);
  }
  return out;
}

function cardInfo(row: SqlRow): ApkgCardInfo {
  return {
    cid: rowNumber(row.id),
    did: rowNumber(row.did),
    ord: rowNumber(row.ord),
    type: rowNumber(row.type),
    queue: rowNumber(row.queue),
    due: rowNumber(row.due),
    ivl: rowNumber(row.ivl),
    factor: rowNumber(row.factor),
    reps: rowNumber(row.reps),
    lapses: rowNumber(row.lapses),
    left: rowNumber(row.left),
  };
}

export function readApkgCollection(bytes: Uint8Array): ApkgCollection {
  const tables = readSqliteTables(bytes, [
    'col',
    'notes',
    'cards',
    'revlog',
    'notetypes',
    'fields',
    'decks',
  ]);
  const colRow = tables.col?.[0] ?? {};
  const crt = rowNumber(colRow.crt) || 0;
  const notetypes = readNotetypes(tables, str(colRow.models));
  const deckNames = readDecks(tables, str(colRow.decks));

  const cardsByNid = new Map<number, ApkgCardInfo[]>();
  for (const row of tables.cards ?? []) {
    const nid = rowNumber(row.nid);
    if (!nid) continue;
    const list = cardsByNid.get(nid) ?? [];
    list.push(cardInfo(row));
    cardsByNid.set(nid, list);
  }
  for (const list of cardsByNid.values()) list.sort((a, b) => a.ord - b.ord);

  const revlog: ApkgRevlog[] = (tables.revlog ?? []).map((row) => ({
    id: rowNumber(row.id),
    cid: rowNumber(row.cid),
    ease: rowNumber(row.ease),
    ivl: rowNumber(row.ivl),
    factor: rowNumber(row.factor),
  }));

  const notes: ApkgNote[] = [];
  for (const row of tables.notes ?? []) {
    const fields = str(row.flds).split('\u001f');
    const mid = rowNumber(row.mid);
    const nt = notetypes.get(mid);
    const cards = cardsByNid.get(rowNumber(row.id)) ?? [];
    const did = cards[0]?.did ?? 0;
    const media = collectFieldMedia(fields);
    const text = fields
      .map((f) => htmlToText(f, () => {}, { mediaPlaceholder: false }))
      .filter(Boolean)
      .join('\n')
      .trim();
    const fieldNames = nt?.fields.length
      ? nt.fields
      : fields.map((_, i) => t('apkg.fieldN', { n: i + 1 }));
    const tags = str(row.tags).split(/\s+/).filter(Boolean);
    notes.push({
      id: rowNumber(row.id),
      guid: str(row.guid),
      mid,
      notetype: nt?.name ?? t('apkg.unknownNotetype'),
      notetypeKind: nt?.kind ?? 0,
      fieldNames,
      fields,
      deckId: did,
      deckName: deckNames.get(did) ?? t('apkg.unknownDeck'),
      tags,
      cards,
      images: media.images,
      audioRefs: media.audioRefs,
      text,
      hasMasks: false,
      emptySvg: media.looseSvg.length,
    });
  }

  const deckCounts = new Map<number, number>();
  for (const n of notes) deckCounts.set(n.deckId, (deckCounts.get(n.deckId) ?? 0) + 1);
  const decks: ApkgDeck[] = [...deckNames.entries()]
    .map(([id, name]) => ({ id, name, count: deckCounts.get(id) ?? 0 }))
    .filter((d) => d.count > 0)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));

  const collection: ApkgCollection = { crt, notes, decks, revlog, stats: emptyStats() };
  collection.stats = computeApkgStats(collection);
  return collection;
}

function emptyStats(): ApkgStats {
  return {
    decks: 0,
    notes: 0,
    cards: 0,
    mediaFiles: 0,
    images: 0,
    audios: 0,
    svgs: 0,
    emptySvg: 0,
    refs: 0,
    maskImages: 0,
    maskRegions: 0,
    approxRegions: 0,
    scheduledCards: 0,
    overdue: 0,
    today: 0,
    future: 0,
    history: 0,
  };
}

function dueDate(card: ApkgCardInfo, crt: number): Date | null {
  if (card.type === 0 && card.queue === 0 && card.ivl === 0 && card.reps === 0) return null;
  if (card.type === 2 || card.queue === 2) {
    return new Date((crt + card.due * 86400) * 1000);
  }
  /* 学习/重学卡的 due 是 epoch 秒；少数导出会把它写成天数，用大小判断 */
  if (card.due > 1_000_000_000) return new Date(card.due * 1000);
  if (crt > 0) return new Date((crt + card.due * 86400) * 1000);
  return null;
}

export function computeApkgStats(col: ApkgCollection): ApkgStats {
  const stats = emptyStats();
  stats.decks = col.decks.length;
  stats.notes = col.notes.length;
  stats.history = col.revlog.length;
  const imageNames = new Set<string>();
  const audioNames = new Set<string>();
  const svgNames = new Set<string>();
  let refs = 0;
  for (const note of col.notes) {
    stats.cards += note.cards.length;
    for (const img of note.images) {
      imageNames.add(img.name);
      refs += 1;
      if (img.svgName) svgNames.add(img.svgName);
      if (img.masks.length) {
        stats.maskImages += 1;
        stats.maskRegions += img.masks.length;
        stats.approxRegions += img.approx;
      }
    }
    for (const a of note.audioRefs) {
      audioNames.add(a);
      refs += 1;
    }
    stats.emptySvg += note.emptySvg;
  }
  stats.images = imageNames.size;
  stats.audios = audioNames.size;
  stats.svgs = svgNames.size;
  stats.mediaFiles = imageNames.size + audioNames.size + svgNames.size;
  stats.refs = refs;
  const now = Date.now();
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const tomorrow = new Date(startOfToday.getTime() + 86400000);
  for (const note of col.notes) {
    for (const card of note.cards) {
      const due = dueDate(card, col.crt);
      if (!due) continue;
      stats.scheduledCards += 1;
      if (due.getTime() < startOfToday.getTime()) stats.overdue += 1;
      else if (due.getTime() < tomorrow.getTime()) stats.today += 1;
      else stats.future += 1;
    }
  }
  return stats;
}

/* ---------------- 异步补遮罩：svg 字节在 zip 里 ---------------- */

/**
 * 把每条笔记配对的 svg 从包里取出来解析，填进 image.masks。
 * 只读有引用的 svg；105 个空壳也就是 105 次小文件解压，可接受。
 */
export async function loadApkgMasks(pkg: ApkgPackage, col: ApkgCollection): Promise<void> {
  for (const note of col.notes) {
    let empty = note.emptySvg;
    for (const img of note.images) {
      if (!img.svgName) continue;
      const bytes = await readApkgMedia(pkg, img.svgName);
      if (!bytes) {
        img.emptySvg = true;
        empty += 1;
        continue;
      }
      const result = parseSvgMasks(new TextDecoder().decode(bytes));
      img.masks = result.regions;
      img.approx = result.approx;
      img.emptySvg = result.empty;
      if (result.empty) empty += 1;
      if (result.regions.length) note.hasMasks = true;
    }
    note.emptySvg = empty;
  }
  col.stats = computeApkgStats(col);
}

/* ---------------- 卡片生成 ---------------- */

function tagsComment(tags: readonly string[]): string | undefined {
  return tags.length ? t('anki.tagsLine', { tags: tags.join(' ') }) : undefined;
}

function truncate(s: string, n = 40): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, n);
}

function firstLine(s: string): string {
  return s.split('\n').map((x) => x.trim()).find(Boolean) ?? '';
}

function baseKey(note: ApkgNote): string {
  if (note.guid) return `anki:guid:${note.guid}`;
  return `anki:${fnv1a(`${note.notetype}\u0000${note.fields.join('\u0001')}`)}`;
}

function ratingOf(ease: number): string {
  if (ease === 1) return 'again';
  if (ease === 2) return 'hard';
  if (ease === 4) return 'easy';
  return 'good';
}

function mapEase(factor: number): number {
  const ease = factor > 100 ? factor / 1000 : factor > 0 ? factor : 2.5;
  /* Anki ease 1.3–5.0 → FSRS D 1–10，2.5 落在 5 附近 */
  return Math.max(1, Math.min(10, 5 + (2.5 - ease) * 3.0));
}

function scheduleFor(
  note: ApkgNote,
  card: ApkgCardInfo | undefined,
  col: ApkgCollection,
  now: number,
  revlogByCid: ReadonlyMap<number, readonly ApkgRevlog[]>,
): ImportedSchedule | undefined {
  if (!card) return undefined;
  const due = dueDate(card, col.crt);
  const hasProgress = !!due || card.type !== 0 || card.queue !== 0 || card.reps > 0 || card.ivl > 0;
  if (!hasProgress) return undefined;

  /* 复习历史按卡号一次性建索引（2026-12-02）：以前每张卡都 filter 全量 revlog，
     一万张 × 十万条历史就是十亿次比较，预览直接卡死。 */
  const historyRows = revlogByCid.get(card.cid) ?? [];
  const history: ReviewHistoryEntry[] = historyRows.map((r, i) => {
    const days = Math.max(0, r.ivl);
    return {
      timestamp: new Date(r.id).toISOString(),
      stage: i,
      rating: ratingOf(r.ease),
      stability: days || undefined,
      stabilityShort: days ? days * 0.8 : undefined,
      difficulty: mapEase(r.factor),
    };
  });
  const last = historyRows[historyRows.length - 1];
  const intervalDays = card.ivl > 0
    ? card.ivl
    : due
      ? Math.max(1 / 1440, (due.getTime() - now) / 86400000)
      : 1;
  const stability = Math.max(1 / 1440, Math.min(36500, intervalDays));
  const reviewStart = history[0]?.timestamp ?? new Date(now).toISOString();
  return {
    reviewStart,
    stage: 1,
    phase: card.type === 3 || card.queue === 3 ? 'relearn' : 'fsrs',
    stability,
    stabilityShort: Math.max(1 / 1440, stability * 0.8),
    difficulty: mapEase(card.factor),
    reviewHistory: history,
    totalReviews: Math.max(card.reps, history.length),
    averageConfidence: 0,
    nextReviewDate: due ? due.toISOString() : null,
    lastReviewed: last ? new Date(last.id).toISOString() : null,
    lastDifficulty: last ? ratingOf(last.ease) : null,
    suspended: card.queue === -1,
    buriedUntil: card.queue === -2 || card.queue === -3
      ? (due ? due.toISOString() : new Date(now + 86400000).toISOString())
      : undefined,
  };
}

function makeCard(
  note: ApkgNote,
  key: string,
  text: string,
  displayTitle: string,
  mode: ReviewCard['mode'],
): ReviewCard {
  return {
    key,
    bookTitle: note.deckName,
    chapterTitle: note.notetype,
    text,
    displayTitle: truncate(displayTitle || note.deckName),
    comment: tagsComment(note.tags),
    mode,
  };
}

function mediaCard(note: ApkgNote, key: string, images: ApkgImage[], schedule?: ImportedSchedule): ParsedApkgCard {
  const imageNames = images.map((i) => i.name);
  const card = makeCard(
    note,
    key,
    note.text,
    firstLine(note.text) || (imageNames[0] ? baseName(imageNames[0]) : t('apkg.imageCard')),
    'media',
  );
  card.frontHint = t('apkg.imageHint');
  card.media = {
    images: [],
    ...(note.audioRefs[0] ? { audio: '' } : {}),
  };
  return {
    card,
    syntax: 'media',
    mediaRefs: [...imageNames, ...(note.audioRefs[0] ? [note.audioRefs[0]] : [])],
    schedule,
  };
}

function occlusionCard(
  note: ApkgNote,
  key: string,
  image: ApkgImage,
  schedule?: ImportedSchedule,
): ParsedApkgCard {
  const card = makeCard(
    note,
    key,
    note.text,
    firstLine(note.text) || baseName(image.name),
    'occlusion',
  );
  card.occlusion = { image: '', regions: image.masks.map((r) => ({ ...r })) };
  return { card, syntax: 'occlusion', mediaRefs: [image.name], schedule };
}

/**
 * 按用户选择生成 bz 卡片。
 *
 * `keepMasks=false`：所有图按普通图文卡，遮罩数据丢弃；
 * `keepProgress=false`：不带 schedule，全部按新卡起排。
 */
export function buildApkgCards(col: ApkgCollection, opts: ApkgBuildOptions): ParsedApkgCard[] {
  const now = opts.now ?? Date.now();
  const revlogByCid = new Map<number, ApkgRevlog[]>();
  if (opts.keepProgress) {
    for (const row of col.revlog) {
      if (row.id <= 0) continue;
      const list = revlogByCid.get(row.cid);
      if (list) list.push(row);
      else revlogByCid.set(row.cid, [row]);
    }
    for (const list of revlogByCid.values()) list.sort((a, b) => a.id - b.id);
  }
  const out: ParsedApkgCard[] = [];
  for (const note of col.notes) {
    const base = baseKey(note);
    const sourceCards = note.cards.length ? note.cards : [{
      cid: 0, did: note.deckId, ord: 0, type: 0, queue: 0, due: 0, ivl: 0, factor: 0, reps: 0, lapses: 0, left: 0,
    }];
    const schedule = opts.keepProgress ? scheduleFor(note, sourceCards[0], col, now, revlogByCid) : undefined;
    const hasImages = note.images.length > 0;
    const hasAudio = note.audioRefs.length > 0;

    if (hasImages || (hasAudio && !note.text)) {
      const masked = opts.keepMasks ? note.images.filter((i) => i.masks.length > 0) : [];
      const plain = note.images.filter((i) => !i.masks.length);
      if (masked.length) {
        masked.forEach((img, i) => {
          out.push(occlusionCard(note, `${base}#occ${i + 1}`, img, i === 0 ? schedule : undefined));
        });
        if (plain.length || hasAudio) out.push(mediaCard(note, `${base}#img`, plain, undefined));
      } else {
        out.push(mediaCard(note, base, note.images, schedule));
      }
      continue;
    }

    const firstText = htmlToText(note.fields[0] ?? '', () => {}, { mediaPlaceholder: false }).trim();
    const restText = note.fields
      .slice(1)
      .map((f) => htmlToText(f, () => {}, { mediaPlaceholder: false }).trim())
      .filter(Boolean)
      .join('\n')
      .trim();
    const tokens = clozeTokens(firstText);
    if (note.notetypeKind === 1 || tokens.length) {
      const nums = [...new Set(tokens.map((x) => x.num))].sort((a, b) => a - b);
      if (!nums.length) {
        /* 挖空类型却没有标记：退化成问答，但至少不丢内容 */
        if (firstText && restText) {
          const card = makeCard(note, base, restText, firstText, 'flashcard');
          card.qa = { q: firstText, a: restText, at: now };
          out.push({ card, syntax: 'qa', mediaRefs: note.audioRefs, schedule });
        }
        continue;
      }
      const full = renderCloze(firstText, tokens, null).text;
      const text = restText ? `${full}\n${restText}` : full;
      nums.forEach((n, index) => {
        const part = renderCloze(firstText, tokens, new Set([n]));
        const card = makeCard(
          note,
          `${base}#c${n}`,
          text,
          part.text.replace(/\{\{\d+\}\}/g, '').trim(),
          'cloze',
        );
        card.cloze = { text: part.text, blanks: part.blanks, at: now };
        out.push({
          card,
          syntax: 'cloze',
          mediaRefs: note.audioRefs,
          schedule: index === 0 ? schedule : undefined,
        });
      });
      continue;
    }

    if (!firstText && !restText) continue;
    const front = firstText || note.deckName;
    const back = restText || firstText;
    sourceCards.forEach((sc, index) => {
      const reversed = index > 0 && /revers|反向|反轉|反转/i.test(note.notetype);
      const q = reversed ? back : front;
      const a = reversed ? front : back;
      const key = index === 0 ? base : `${base}${reversed ? '#rev' : `#c${sc.ord}`}`;
      const card = makeCard(note, key, a, q, 'flashcard');
      card.qa = { q, a, at: now };
      if (reversed) card.reverseOf = base;
      out.push({
        card,
        syntax: 'qa',
        mediaRefs: note.audioRefs,
        schedule: opts.keepProgress && index === 0 ? scheduleFor(note, sc, col, now, revlogByCid) : undefined,
      });
    });
  }
  return out;
}

/**
 * 把已落盘的媒体路径写回卡片：图文卡的 images、音频卡的 audio、遮挡卡的 image。
 * 传入 `written` 是「引用名 → 库内相对路径」，缺的引用直接跳过（预览会显示缺媒体数）。
 */
export function attachApkgMedia(
  cards: ParsedApkgCard[],
  written: ReadonlyMap<string, string>,
): { matched: number; missing: number } {
  let matched = 0;
  let missing = 0;
  for (const item of cards) {
    const images: string[] = [];
    let audio = '';
    for (const ref of item.mediaRefs) {
      const target = written.get(ref);
      if (!target) {
        missing += 1;
        continue;
      }
      matched += 1;
      if (isAudio(ref)) audio = target;
      else images.push(target);
    }
    if (item.card.mode === 'occlusion' && item.card.occlusion) {
      const first = images[0] ?? '';
      item.card.occlusion = { image: first, regions: item.card.occlusion.regions };
    } else if (item.card.media) {
      item.card.media = {
        ...item.card.media,
        images,
        ...(audio ? { audio } : {}),
      };
    }
  }
  return { matched, missing };
}
