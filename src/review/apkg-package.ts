/* ============================================================
 * bz · .apkg / .colpkg 容器读取（review/apkg-package.ts）
 *
 * 只做「开包」：认出 v1/v2 旧容器，取出 collection SQLite 与媒体索引；
 * 真正把笔记翻译成卡片在 apkg-model.ts。
 *
 * 新版 Anki 默认导出 v3（collection.anki21b，zstd 压缩，媒体清单是 protobuf）。
 * 本期先给明确引导：回 Anki 导出时勾「Support older Anki versions」。不静默
 * 打开 v2/v3 包里那个 decoy collection.anki2——它只有一句「请升级 Anki」。
 * ============================================================ */
import { extractZipEntryAsync, readZipEntries, type ZipEntry } from '../core/zip';
import { t } from '../i18n/strings';
import { protoVarint } from './apkg-proto';

export type ApkgFormat = 'v1' | 'v2';

export type ApkgErrorCode = 'modern' | 'noCollection' | 'badMedia' | 'badZip';

export class ApkgError extends Error {
  readonly code: ApkgErrorCode;

  constructor(code: ApkgErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'ApkgError';
    this.code = code;
  }
}

export interface ApkgPackage {
  format: ApkgFormat;
  /** collection.anki2 / collection.anki21 的 SQLite 字节 */
  collection: Uint8Array;
  /** 卡片 HTML 里的文件名 → zip 条目 */
  media: Map<string, ZipEntry>;
  /** 包里 media 清单声明的文件名（去重、保持清单顺序） */
  mediaNames: string[];
  /** 原始 zip 字节，取媒体时还要用 */
  bytes: Uint8Array;
}

function entryByName(entries: readonly ZipEntry[], name: string): ZipEntry | null {
  return entries.find((e) => e.name === name) ?? null;
}

/** `media` 清单：v1/v2 是 JSON {"0":"a.png"}；v3 是 zstd protobuf，本期不读。 */
async function readMediaManifest(
  bytes: Uint8Array,
  entries: readonly ZipEntry[],
  mediaEntry: ZipEntry | null,
): Promise<Map<string, ZipEntry>> {
  const out = new Map<string, ZipEntry>();
  if (!mediaEntry) return out;
  let raw: Uint8Array;
  try {
    raw = await extractZipEntryAsync(bytes, mediaEntry);
  } catch {
    throw new ApkgError('badMedia', t('apkg.err.mediaManifest'));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new ApkgError('badMedia', t('apkg.err.mediaManifest'));
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApkgError('badMedia', t('apkg.err.mediaManifest'));
  }
  for (const [entryName, fileName] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof fileName !== 'string' || !fileName) continue;
    const entry =
      entryByName(entries, entryName) ??
      entryByName(entries, `media/${entryName}`) ??
      entryByName(entries, `media\\${entryName}`);
    /* 清单指向不存在的条目：不阻断整包，导入时按「缺媒体」计 */
    if (entry) out.set(fileName, entry);
  }
  return out;
}

/**
 * 打开 .apkg。只解 collection 与 media 清单；媒体文件按需再解，避免整包展开。
 */
export async function readApkgPackage(bytes: Uint8Array): Promise<ApkgPackage> {
  let entries: ZipEntry[];
  try {
    entries = readZipEntries(bytes);
  } catch {
    throw new ApkgError('badZip', t('apkg.err.badZip'));
  }

  const hasModern = entries.some((e) => e.name === 'collection.anki21b');
  const metaEntry = entryByName(entries, 'meta');
  let metaVersion: number | null = null;
  if (metaEntry) {
    try {
      metaVersion = protoVarint(await extractZipEntryAsync(bytes, metaEntry), 1);
    } catch {
      metaVersion = null;
    }
  }
  if (hasModern || metaVersion === 3) {
    throw new ApkgError('modern', t('apkg.err.modern'));
  }

  const isV2 = !!entryByName(entries, 'collection.anki21');
  const collectionEntry = isV2
    ? entryByName(entries, 'collection.anki21')
    : entryByName(entries, 'collection.anki2');
  if (!collectionEntry) throw new ApkgError('noCollection', t('apkg.err.noCollection'));

  let collection: Uint8Array;
  try {
    collection = await extractZipEntryAsync(bytes, collectionEntry);
  } catch {
    throw new ApkgError('badZip', t('apkg.err.badZip'));
  }

  const media = await readMediaManifest(bytes, entries, entryByName(entries, 'media'));
  return {
    format: isV2 ? 'v2' : 'v1',
    collection,
    media,
    mediaNames: [...media.keys()],
    bytes,
  };
}

/** 按卡片 HTML 里的文件名取媒体字节；没有 / 解不开 → null（导入按缺媒体计）。 */
export async function readApkgMedia(pkg: ApkgPackage, name: string): Promise<Uint8Array | null> {
  const entry = pkg.media.get(name);
  if (!entry) return null;
  try {
    return await extractZipEntryAsync(pkg.bytes, entry);
  } catch {
    return null;
  }
}
