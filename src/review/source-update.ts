/* ============================================================
 * bz · 「按原文更新」的取文（review/source-update.ts）
 *
 * 把笔记当前内容读出来，再交给 source-relocate 找回卡片当初那段。
 * 只读，不写盘；写回仍走 DataManager.updateCard（排期与历史一个字节不动）。
 * ============================================================ */
import type { App } from 'obsidian';
import type { ReviewCard } from './data';
import { relocateSourceText } from './source-relocate';
import { frontmatterLength } from './add-flow-model';

export type SourceUpdateResult =
  | {
    ok: true;
    text: string;
    sourceNote: { path: string; from: number; to: number };
    exact: boolean;
    /** false = 旧段落已经找不到了，带回来的是整篇笔记（更新面板照样打开） */
    located: boolean;
  }
  | { ok: false; reason: 'noSource' | 'missing' };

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
  };
}
