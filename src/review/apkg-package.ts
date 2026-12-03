/* ============================================================
 * bz · .apkg / .colpkg 容器读取（review/apkg-package.ts）
 *
 * 只做「开包」：认出 v1 / v2 / v3 三种容器，取出 collection SQLite 与媒体索引；
 * 真正把笔记翻译成卡片在 apkg-model.ts。
 *
 * 三种容器的差别（对照 Anki 官方 package/meta.rs）：
 *   · v1：collection.anki2，SQLite 不压缩，媒体清单是 JSON；
 *   · v2：collection.anki21，SQLite 不压缩，媒体清单是 JSON；
 *   · v3：collection.anki21b，SQLite 与媒体清单都 zstd 压缩，清单是 protobuf，
 *         媒体条目按序号命名（0、1、2…），每个媒体文件本身也 zstd 压缩。
 *
 * v3 是 Anki 2.1.50+ 的默认导出格式。以前这层直接劝用户回 Anki 勾「支持旧版」，
 * 2026-12-03 起直接读——用户不该为了导入去改导出设置。
 * ============================================================ */
import { extractZipEntryAsync, readZipEntries, type ZipEntry } from '../core/zip';
import { t } from '../i18n/strings';
import { readProtoFields, protoString, protoVarint } from './apkg-proto';
import { zstdDecompress } from './apkg-zstd';

export type ApkgFormat = 'v1' | 'v2' | 'v3';

export type ApkgErrorCode = 'modern' | 'noCollection' | 'badMedia' | 'badZip' | 'zstd';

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
  /** collection.anki2 / collection.anki21 / collection.anki21b（已解压）的 SQLite 字节 */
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

/** `media` 清单：v1/v2 是 JSON {"0":"a.png"}。 */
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
 * v3 的 `media` 清单：zstd 压缩的 `MediaEntries` protobuf。
 *
 * message MediaEntries { repeated MediaEntry entries = 1; }
 * message MediaEntry   { string name = 1; uint32 size = 2; bytes sha1 = 3; }
 *
 * 条目在清单里的顺序就是 zip 里的文件名（"0"、"1"…），不从 name 推。
 */
async function readModernMediaManifest(
  bytes: Uint8Array,
  entries: readonly ZipEntry[],
  mediaEntry: ZipEntry | null,
): Promise<Map<string, ZipEntry>> {
  const out = new Map<string, ZipEntry>();
  if (!mediaEntry) return out;

  let decoded: Uint8Array;
  try {
    const raw = await extractZipEntryAsync(bytes, mediaEntry);
    if (!raw.length) return out;
    decoded = zstdDecompress(raw);
  } catch {
    throw new ApkgError('badMedia', t('apkg.err.mediaManifest'));
  }

  let entriesProto: ReturnType<typeof readProtoFields>;
  try {
    entriesProto = readProtoFields(decoded);
  } catch {
    throw new ApkgError('badMedia', t('apkg.err.mediaManifest'));
  }

  let index = 0;
  for (const field of entriesProto) {
    if (field.number !== 1) continue;
    /* 每个 entries 条目都占一个 zip 序号，哪怕条目本身是空消息 */
    const zipName = String(index);
    index += 1;
    if (!field.bytes.length) continue;
    let name = '';
    try {
      name = protoString(field.bytes, 1);
    } catch {
      name = '';
    }
    if (!name) continue;
    const entry =
      entryByName(entries, zipName) ??
      entryByName(entries, `media/${zipName}`) ??
      entryByName(entries, `media\\${zipName}`);
    /* 清单指向不存在的条目：不阻断整包，导入时按「缺媒体」计 */
    if (entry) out.set(name, entry);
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

  const metaEntry = entryByName(entries, 'meta');
  let metaVersion: number | null = null;
  if (metaEntry) {
    try {
      metaVersion = protoVarint(await extractZipEntryAsync(bytes, metaEntry), 1);
    } catch {
      metaVersion = null;
    }
  }

  /* meta 里是 1/2/3 之外的版本：比我们认识的新，别猜着读。 */
  if (metaVersion !== null && metaVersion !== 1 && metaVersion !== 2 && metaVersion !== 3) {
    throw new ApkgError('modern', t('apkg.err.modern'));
  }

  const hasModern = entries.some((e) => e.name === 'collection.anki21b');
  if (hasModern || metaVersion === 3) {
    const collectionEntry = entryByName(entries, 'collection.anki21b');
    if (!collectionEntry) throw new ApkgError('noCollection', t('apkg.err.noCollection'));

    let collection: Uint8Array;
    try {
      collection = zstdDecompress(await extractZipEntryAsync(bytes, collectionEntry));
    } catch {
      throw new ApkgError('zstd', t('apkg.err.zstd'));
    }
    const media = await readModernMediaManifest(bytes, entries, entryByName(entries, 'media'));
    return {
      format: 'v3',
      collection,
      media,
      mediaNames: [...media.keys()],
      bytes,
    };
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
    const raw = await extractZipEntryAsync(pkg.bytes, entry);
    return pkg.format === 'v3' ? zstdDecompress(raw) : raw;
  } catch {
    return null;
  }
}
