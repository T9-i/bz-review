/* ============================================================
 * bz · 「按来源更新」的取文（review/source-update.ts）
 *
 * 卡片的来源只有三种：
 *   · 笔记选段：sourceNote 记了路径 + 字符范围，读笔记后重新定位；
 *   · 书内划线：钥匙是 reader:<书>:<划线>，向 bz Reader 要这本书的最新划线；
 *   · 媒体 / 遮挡：来源就是文件本身，交给编辑面板换文件（这里只认型）。
 *
 * 只读，不写盘；写回仍走 DataManager.updateCard（排期与历史一个字节不动）。
 * ============================================================ */
import type { App } from 'obsidian';
import type { ReviewCard } from './data';
import { relocateSourceText } from './source-relocate';
import { frontmatterLength } from './add-flow-model';
import { findReaderReviewApi } from './reader-source';

export type SourceUpdateResult =
  | {
    ok: true;
    text: string;
    sourceNote: { path: string; from: number; to: number };
    exact: boolean;
    /** false = 旧段落已经找不到了，带回来的是整篇笔记（更新面板照样打开） */
    located: boolean;
    label: string;
  }
  | { ok: false; reason: 'noSource' | 'missing' };

/** 按来源更新能处理哪一类来源；none = 这张卡没有可回查的来源 */
export type CardSourceKind = 'note' | 'reader' | 'media' | 'occlusion' | 'none';

/** 书内划线卡的钥匙：reader:<bookId>:<highlightId>（AI 章节卡是 reader:<bookId>:ai:<hash>） */
export function readerKeyParts(key: string): { bookId: string; markId: string } | null {
  const m = /^reader:([^:]+):(.+)$/.exec(String(key ?? '').trim());
  if (!m) return null;
  const bookId = m[1].trim();
  const markId = m[2].trim();
  if (!bookId || !markId || markId.startsWith('ai:')) return null;
  return { bookId, markId };
}

/** AI 章节卡的钥匙：reader:<bookId>:ai:<hash>（来源是整章正文，更新时按旧文重定位） */
export function readerAiKeyParts(key: string): { bookId: string; hash: string } | null {
  const m = /^reader:([^:]+):ai:(.+)$/.exec(String(key ?? '').trim());
  if (!m) return null;
  const bookId = m[1].trim();
  const hash = m[2].trim();
  return bookId && hash ? { bookId, hash } : null;
}

/** 这张卡能不能按来源更新，以及来源是哪一类 */
export function cardSourceKind(card: ReviewCard | undefined): CardSourceKind {
  if (!card) return 'none';
  if (card.occlusion || card.mode === 'occlusion') return 'occlusion';
  if (card.media || card.mode === 'media') return 'media';
  if (String(card.sourceNote?.path ?? '').trim()) return 'note';
  if (readerKeyParts(card.key) || readerAiKeyParts(card.key)) return 'reader';
  return 'none';
}

export interface ReaderSourceResult {
  ok: true;
  text: string;
  label: string;
  exact: boolean;
  /** false = 旧段落在整章里没定位到，带回来的是整章正文 */
  located?: boolean;
}

export type CardSourceResult =
  | SourceUpdateResult
  | (ReaderSourceResult & { sourceNote?: undefined })
  | { ok: false; reason: 'noSource' | 'missing' | 'readerMissing' };

function baseName(path: string): string {
  return String(path ?? '').split('/').pop() || path;
}

/**
 * 读笔记并重新定位出处。
 *
 * 找不到旧段落也不再拒绝更新：直接把整篇正文交回去（located=false），
 * 让用户在面板里重新挖空。只有笔记本身没了才报 missing。
 */
export async function readUpdatedSource(app: App, card: ReviewCard): Promise<SourceUpdateResult> {
  const src = card?.sourceNote;
  const path = String(src?.path ?? '').trim();
  if (!src || !path) return { ok: false, reason: 'noSource' };

  const vault = (app as unknown as {
    vault?: { getAbstractFileByPath(p: string): unknown; cachedRead(f: never): Promise<string> };
  }).vault;
  const file = vault?.getAbstractFileByPath(path) as { path?: string } | null;
  if (!file || typeof file.path !== 'string') return { ok: false, reason: 'missing' };

  let content = '';
  try {
    content = String(await vault!.cachedRead(file as never) ?? '');
  } catch {
    return { ok: false, reason: 'missing' };
  }
  if (!content.trim()) return { ok: false, reason: 'missing' };

  const found = relocateSourceText(content, String(card.text ?? ''), Number(src.from) || 0);
  const skip = frontmatterLength(content);
  if (!found || !found.text.trim()) {
    /* 旧段落整段被删/被无关内容顶掉：不取消更新，把整篇正文带进面板重新挖。
       空位还原按钮仍会显示，点了大概率是 0，由面板提示用户重挖。 */
    const body = content.slice(skip);
    if (!body.trim()) return { ok: false, reason: 'missing' };
    return {
      ok: true,
      text: body,
      sourceNote: { path, from: skip, to: content.length },
      exact: false,
      located: false,
      label: baseName(path),
    };
  }

  /* 整篇笔记卡模糊找回时会从文件头开始；正文不含 frontmatter，和制卡时保持同口径 */
  let text = found.text;
  let from = found.from;
  if (!found.exact && skip > 0 && from === 0) {
    const body = content.slice(skip);
    if (body.trim()) {
      text = body;
      from = skip;
    }
  }

  return {
    ok: true,
    text,
    sourceNote: { path, from, to: found.to },
    exact: found.exact,
    located: true,
    label: baseName(path),
  };
}

/**
 * 书内来源：划线卡按划线 id 取原文；AI 章节卡按 chapterTitle 找章，读整章后
 * 用旧文重定位。Reader 没装 / 书删了 / 划线或章节删了都返回可读原因，绝不抛错。
 */
export async function readReaderSource(app: App, card: ReviewCard): Promise<CardSourceResult> {
  const markParts = readerKeyParts(card.key);
  const aiParts = readerAiKeyParts(card.key);
  if (!markParts && !aiParts) return { ok: false, reason: 'noSource' };
  const api = findReaderReviewApi(app);
  if (!api) return { ok: false, reason: 'readerMissing' };
  const bookId = (markParts ?? aiParts)!.bookId;
  try {
    const cat = await api.reviewCatalog(bookId);
    const book = cat.book;
    if (!book) return { ok: false, reason: 'missing' };

    if (markParts) {
      const mark = book.marks?.find((m) => String(m.id) === markParts.markId);
      const text = String(mark?.text ?? '');
      if (!mark || !text.trim()) return { ok: false, reason: 'missing' };
      const chapter = String(mark.chapterTitle ?? '').trim();
      return {
        ok: true,
        text,
        label: `${book.title || bookId}${chapter ? ' · ' + chapter : ''}`,
        exact: text === String(card.text ?? ''),
        located: true,
      };
    }

    /* AI 章节卡：章名是制卡时记下的；找不到同名章就不猜，免得拿错章更新 */
    const wanted = String(card.chapterTitle ?? '').trim();
    const chapters = book.chapters ?? [];
    const chapter = wanted
      ? (chapters.find((c) => String(c.title ?? '').trim() === wanted)
        ?? chapters.find((c) => {
          const title = String(c.title ?? '').trim();
          return !!title && (title.includes(wanted) || wanted.includes(title));
        }))
      : chapters[0];
    if (!chapter) return { ok: false, reason: 'missing' };
    const raw = String(await api.reviewChapterText(bookId, chapter.index) ?? '');
    if (!raw.trim()) return { ok: false, reason: 'missing' };
    const label = `${book.title || bookId} · ${chapter.title}`;
    const found = relocateSourceText(raw, String(card.text ?? ''), 0);
    if (found?.text.trim()) {
      return { ok: true, text: found.text, label, exact: found.exact, located: true };
    }
    /* 旧段落在新章里整段没了：把整章交回去，让用户重新确认 */
    return { ok: true, text: raw, label, exact: false, located: false };
  } catch {
    return { ok: false, reason: 'missing' };
  }
}

/** 统一入口：按卡片来源类型取最新内容；媒体/遮挡不走这条 */
export async function readCardSource(app: App, card: ReviewCard): Promise<CardSourceResult> {
  const kind = cardSourceKind(card);
  if (kind === 'reader') return readReaderSource(app, card);
  if (kind === 'note') return readUpdatedSource(app, card);
  return { ok: false, reason: 'noSource' };
}
