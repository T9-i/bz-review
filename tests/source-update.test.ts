import { describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import { readUpdatedSource } from '../src/review/source-update';

function appOf(files: Record<string, string>): App {
  return {
    vault: {
      getAbstractFileByPath: (p: string) => (p in files ? { path: p } : null),
      cachedRead: async (f: { path: string }) => files[f.path],
    },
  } as unknown as App;
}

const OLD = '短时记忆的容量约为七个组块，超过就需要借助组块来突破；长时记忆几乎无限。';

function card(text: string) {
  return {
    key: 'note:a.md:8:55',
    bookTitle: 'a',
    text,
    sourceNote: { path: 'a.md', from: 8, to: 8 + text.length },
  } as never;
}

describe('readUpdatedSource', () => {
  it('旧段落还在：定位到原段，located=true', async () => {
    const note = `# 标题\n\n${OLD}\n`;
    const res = await readUpdatedSource(appOf({ 'a.md': note }), card(OLD));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.located).toBe(true);
    expect(res.text).toBe(OLD);
  });

  it('整段被无关内容覆盖：不取消，带整篇正文回来让用户重挖', async () => {
    const note = '# 标题\n\n今天下午沿着河边走了很久，回来时买了两斤橘子。\n';
    const res = await readUpdatedSource(appOf({ 'a.md': note }), card(OLD));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.located).toBe(false);
    expect(res.text).toContain('今天下午');
    expect(res.sourceNote.from).toBe(0);
    expect(res.sourceNote.to).toBe(note.length);
  });

  it('笔记被删：仍然报 missing', async () => {
    const res = await readUpdatedSource(appOf({}), card(OLD));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('missing');
  });
});
