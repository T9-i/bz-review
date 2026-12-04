import { describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import {
  cardSourceKind,
  readCardSource,
  readReaderSource,
  readerKeyParts,
} from '../src/review/source-update';

function readerApp(marks: Array<{ id: string; text: string; chapterTitle?: string }>): App {
  return {
    plugins: {
      plugins: {
        'bz-reader': {
          readerApi: {
            reviewCatalog: async () => ({
              books: [],
              book: {
                id: 'b1',
                title: '测试书',
                author: '作者',
                chapters: [],
                marks: marks.map((m) => ({
                  id: m.id,
                  chapterIndex: 0,
                  chapterTitle: m.chapterTitle ?? '第一章',
                  text: m.text,
                  comment: '',
                })),
              },
            }),
            reviewChapterText: async () => '',
          },
        },
      },
    },
  } as unknown as App;
}

function readerCard(text: string, key = 'reader:b1:m1') {
  return { key, bookTitle: '测试书', text } as never;
}

describe('按来源更新 · 书内划线', () => {
  it('按划线 id 取回最新原文，并标出与卡上是否一致', async () => {
    const app = readerApp([{ id: 'm1', text: '新的划线原文' }]);
    const res = await readReaderSource(app, readerCard('旧文'));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toBe('新的划线原文');
    expect(res.label).toContain('测试书');
    expect(res.label).toContain('第一章');
    expect(res.exact).toBe(false);
  });

  it('划线被删：返回 missing', async () => {
    const app = readerApp([{ id: 'm2', text: '别的划线' }]);
    const res = await readReaderSource(app, readerCard('旧文'));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('missing');
  });

  it('Reader 没装 / 老版本：返回 readerMissing', async () => {
    const res = await readReaderSource({} as App, readerCard('旧文'));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('readerMissing');
  });

  it('AI 章节卡按章名读整章，并用旧文重定位', async () => {
    const app = {
      plugins: {
        plugins: {
          'bz-reader': {
            readerApi: {
              reviewCatalog: async () => ({
                books: [],
                book: {
                  id: 'b1',
                  title: '测试书',
                  author: '作者',
                  marks: [],
                  chapters: [{ index: 2, title: '第二章' }],
                },
              }),
              reviewChapterText: async () => '第二章开头。旧句还在中间。第二章结尾。',
            },
          },
        },
      },
    } as unknown as App;
    const res = await readReaderSource(app, {
      key: 'reader:b1:ai:abc123',
      bookTitle: '测试书',
      chapterTitle: '第二章',
      text: '旧句还在中间。',
    } as never);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toBe('旧句还在中间。');
    expect(res.label).toContain('第二章');
  });

  it('AI 章节卡找不到同名章：返回 missing，不拿错章', async () => {
    const app = readerApp([]);
    const res = await readReaderSource(app, {
      key: 'reader:b1:ai:abc123',
      bookTitle: '测试书',
      chapterTitle: '不存在的章',
      text: '旧句',
    } as never);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('missing');
  });

  it('AI 章节卡也算书内来源，能按来源更新', () => {
    expect(readerKeyParts('reader:b1:ai:abc123')).toBeNull();
    expect(cardSourceKind(readerCard('旧文', 'reader:b1:ai:abc123'))).toBe('reader');
  });
});

describe('按来源更新 · 来源分类', () => {
  it('笔记出处优先，其次媒体 / 遮挡 / 书内划线', () => {
    expect(cardSourceKind({ key: 'note:a.md:1:2', text: 'x', sourceNote: { path: 'a.md', from: 1, to: 2 } } as never)).toBe('note');
    expect(cardSourceKind({ key: 'manual:1', text: 'x', mode: 'media', media: { images: ['a.png'] } } as never)).toBe('media');
    expect(cardSourceKind({ key: 'manual:2', text: '', mode: 'occlusion', occlusion: { image: 'a.png', regions: [] } } as never)).toBe('occlusion');
    expect(cardSourceKind(readerCard('x'))).toBe('reader');
    expect(cardSourceKind({ key: 'manual:3', text: 'x' } as never)).toBe('none');
  });

  it('readCardSource 统一分派：笔记卡走笔记', async () => {
    const app = {
      vault: {
        getAbstractFileByPath: (p: string) => (p === 'a.md' ? { path: p } : null),
        cachedRead: async () => '# 标题\n\n原文一段。\n',
      },
    } as unknown as App;
    const res = await readCardSource(app, {
      key: 'note:a.md:7:12',
      text: '原文一段。',
      sourceNote: { path: 'a.md', from: 7, to: 12 },
    } as never);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toContain('原文一段');
  });
});
