/* ============================================================
 * bz · 复习卡的媒体自包含（review/media-store.ts）
 *
 * 2026-12-04 口径：制卡时把图片/音频复制进复习自己的数据目录，卡上只存
 * 复制件的路径。原图/音频之后被删除、移动、改名，都不再影响复习。
 *
 * 目录：`<storagePath>/media/<内容哈希>-<原名>`。哈希去重，同一张图被多张
 * 卡引用只存一份；已经在 `storagePath` 下的文件（含 anki-media）不重复复制。
 *
 * 只做文件搬运，不碰排期；读写失败时保留原路径，不把卡弄丢。
 * ============================================================ */
import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { storageDir } from '../core/storage';
import type { ReviewCard } from './data';

/** 复习自带的媒体目录（vault 相对路径） */
export function reviewMediaDir(): string {
  return `${storageDir().replace(/\/+$/, '')}/media`;
}

function normalizePath(p: string): string {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/^\/+/, '');
}

/** 这个路径是不是已经归复习自己管（media 或 anki-media） */
export function isOwnedMediaPath(path: string): boolean {
  const p = normalizePath(path);
  if (!p) return false;
  const root = storageDir().replace(/\/+$/, '');
  return p.startsWith(`${root}/media/`) || p.startsWith(`${root}/anki-media/`);
}

/** FNV-1a 32 位：只用来给复制件起名，不用于安全场景 */
function hashBytes(bytes: Uint8Array): string {
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i += 1) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function safeBaseName(path: string): { stem: string; ext: string } {
  const base = normalizePath(path).split('/').pop() || 'file';
  const dot = base.lastIndexOf('.');
  const rawStem = dot > 0 ? base.slice(0, dot) : base;
  const rawExt = dot > 0 ? base.slice(dot).toLowerCase() : '';
  const stem = rawStem.replace(/[^\w\u4e00-\u9fa5.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'file';
  const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : '';
  return { stem, ext };
}

async function ensureFolder(app: App, path: string): Promise<void> {
  if (app.vault.getAbstractFileByPath(path)) return;
  try {
    if (await app.vault.adapter.exists(path)) return;
  } catch { /* adapter 不支持就继续走 createFolder */ }
  const parent = path.slice(0, path.lastIndexOf('/'));
  if (parent) await ensureFolder(app, parent);
  try {
    await app.vault.createFolder(path);
  } catch (e) {
    try {
      if (await app.vault.adapter.exists(path)) return;
    } catch { /* ignore */ }
    throw e;
  }
}

async function readSource(app: App, path: string): Promise<ArrayBuffer | null> {
  const file = app.vault.getAbstractFileByPath(path);
  if (file instanceof TFile) {
    try {
      return await app.vault.readBinary(file);
    } catch { /* 索引里的文件读不动，退回 adapter */ }
  }
  try {
    return await app.vault.adapter.readBinary(path);
  } catch {
    return null;
  }
}

/**
 * 把一个库内媒体路径复制进复习目录，返回复制件路径。
 *
 * - 已经在复习目录 / anki-media 下：原样返回；
 * - 源文件不存在或读失败：原样返回（卡还在，媒体暂时显示不出来，等文件恢复）；
 * - 同名同内容已存在：直接复用，不重复写盘。
 */
export async function adoptMediaPath(app: App, srcPath: string): Promise<string> {
  const src = normalizePath(srcPath);
  if (!src || isOwnedMediaPath(src)) return srcPath;

  const bytes = await readSource(app, src);
  if (!bytes || bytes.byteLength === 0) return srcPath;

  const { stem, ext } = safeBaseName(src);
  const hash = hashBytes(new Uint8Array(bytes));
  const target = `${reviewMediaDir()}/${hash}-${stem}${ext}`;
  const exists = app.vault.getAbstractFileByPath(target);
  if (exists) return target;
  try {
    if (await app.vault.adapter.exists(target)) return target;
  } catch { /* adapter 不支持，继续创建 */ }

  try {
    await ensureFolder(app, reviewMediaDir());
    try {
      await app.vault.createBinary(target, bytes);
    } catch (e) {
      /* 并发/已存在：能查到就当成功；否则退回 adapter 直写（点目录等索引看不见的情况） */
      if (app.vault.getAbstractFileByPath(target)) return target;
      try {
        await app.vault.adapter.writeBinary(target, bytes);
      } catch {
        throw e;
      }
    }
    return target;
  } catch (e) {
    console.warn('[review] 媒体复制失败，保留原路径：', src, e);
    return srcPath;
  }
}

/** 把一张卡上的图片/音频/遮挡图都换成复习目录里的复制件；没变就返回原对象 */
export async function adoptCardMedia(app: App, card: ReviewCard): Promise<ReviewCard> {
  const media = card?.media;
  const occl = card?.occlusion;
  if (!media && !occl) return card;

  let changed = false;
  const images: string[] = [];
  for (const p of media?.images ?? []) {
    const next = await adoptMediaPath(app, p);
    if (next !== p) changed = true;
    images.push(next);
  }
  const audio = media?.audio ? await adoptMediaPath(app, media.audio) : undefined;
  if (audio !== media?.audio) changed = true;
  const occlImage = occl?.image ? await adoptMediaPath(app, occl.image) : undefined;
  if (occlImage !== occl?.image) changed = true;
  if (!changed) return card;

  return {
    ...card,
    ...(media ? { media: { ...media, images, ...(audio ? { audio } : {}) } } : {}),
    ...(occl && occlImage ? { occlusion: { ...occl, image: occlImage } } : {}),
  };
}
