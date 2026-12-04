/* ============================================================
 * 手动创建卡牌的纯逻辑（review/manual-card.ts）
 *
 * 「创建」面板让用户直接做三种卡：文字 / 媒体 / 图片遮挡。手输与媒体内容没有
 * 文件路径当钥匙，也没有「回到原文」的出处，几件事必须在这里钉住：
 *   1. 同样的内容 → 同一个稳定钥匙（FNV-1a），重复创建能被查重拦住；
 *   2. 文字卡空白一律不收；正文不再设上限，用户写多少存多少；
 *   3. 卡型选择记在本地，下次打开停在上一档。
 *
 * 零 DOM、零 IO，单测直接跑。
 * ============================================================ */
import { t } from '../i18n/strings';

/**
 * 手搓卡的固定来源名（创建那一刻的界面语言）。
 *
 * S9：不再写死中文——英文界面创建的手动卡书名也应是英文。用函数而不是模块级
 * 常量：语言切换后新建卡要跟着变（模块级常量只在首次 import 时求值一次）。
 * 旧卡里存的是创建时的书名，不迁移、不覆盖。
 */
export function manualBookTitle(): string {
  return t('manual.bookTitle');
}

/** 创建面板的三种卡型（顺序＝段控件顺序） */
export const CREATE_KINDS = ['text', 'media', 'occl'] as const;
export type CreateKind = (typeof CREATE_KINDS)[number];

/** 上次用的卡型（App#loadLocalStorage 的键；不写进设置文件，跟库与设备走） */
export const CREATE_KIND_STORAGE_KEY = 'bzrvCreateKind';

/** 任意值 → 合法卡型；不认识的一律回文字（媒体 / 遮挡是后来加的，老数据没有） */
export function createKindOf(value: unknown): CreateKind {
  const raw = typeof value === 'string' ? value.trim() : '';
  return (CREATE_KINDS as readonly string[]).includes(raw) ? (raw as CreateKind) : 'text';
}

/** FNV-1a 散列（8 位十六进制）；文本完全一致才算同一张卡 */
function fnv(raw: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * 文字卡钥匙：去首尾空白后按 FNV-1a 散列，带 manual: 前缀。
 *
 * 不用时间戳/随机数——那样同一段文字每次都算新卡，查重形同虚设。
 */
export function manualCardKey(text: string): string {
  return `manual:${fnv(String(text ?? '').trim())}`;
}

/** 媒体卡钥匙：图片顺序无关（排序后拼），音频与背面说明一起进散列 */
export function mediaCardKey(
  media: { images?: readonly string[]; audio?: string },
  back: string,
): string {
  const images = (media.images ?? []).map((p) => String(p ?? '').trim()).filter(Boolean).sort();
  const audio = String(media.audio ?? '').trim();
  return `media:${fnv(`${images.join('\n')}\n${audio}\n${String(back ?? '').trim()}`)}`;
}

/** 遮挡卡的坐标保留两位小数：画框时像素抖动不该让同一张图算出两个钥匙 */
function roundCoord(n: number): number {
  return Math.round(Number(n) * 100) / 100;
}

/** 图片遮挡钥匙：图片路径 + 每块区域的坐标与答案（顺序即区域顺序） */
export function occlusionCardKey(occlusion: {
  image: string;
  regions: ReadonlyArray<{ x: number; y: number; w: number; h: number; label: string }>;
}): string {
  const regions = (occlusion.regions ?? [])
    .map((r) => [roundCoord(r.x), roundCoord(r.y), roundCoord(r.w), roundCoord(r.h), String(r.label ?? '').trim()].join(','))
    .join(';');
  return `occl:${fnv(`${String(occlusion.image ?? '').trim()}\n${regions}`)}`;
}

export interface ManualTextResult {
  text: string;
  error?: string;
}

/** 归一面板里输入的文字：空白拒绝，正文原样保留（不再截断） */
export function normalizeManualText(raw: string): ManualTextResult {
  const text = String(raw ?? '').trim();
  if (!text) return { text: '', error: t('manual.emptyText') };
  return { text };
}

/**
 * 一张卡是不是创建面板手动做的，以及该回到哪一个页签。
 *
 * 钥匙前缀最稳：manual: / media: / occl: 只由创建面板产出；老数据没有
 * bookTitle 变化、也不会因为用户改牌组而变。
 */
export function createKindOfCard(
  card: { key?: string; mode?: string } | null | undefined,
): CreateKind | null {
  const key = String(card?.key ?? '');
  /* mode 先判：导入/手写数据里可能有 manual: 前缀却存着媒体或遮挡卡，
     按 key 先判会把它送进文字页签，编辑时只能看到「背面说明」。 */
  if (card?.mode === 'media') return 'media';
  if (card?.mode === 'occlusion') return 'occl';
  if (key.startsWith('media:')) return 'media';
  if (key.startsWith('occl:')) return 'occl';
  if (key.startsWith('manual:')) return 'text';
  return null;
}
