import { describe, expect, it } from 'vitest';
import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { adoptCardMedia, adoptMediaPath, isOwnedMediaPath, reviewMediaDir } from '../src/review/media-store';

interface FakeVault {
  files: Map<string, Uint8Array>;
  dirs: Set<string>;
  writes: number;
}

function makeApp(): { app: App; fake: FakeVault } {
  const fake: FakeVault = { files: new Map(), dirs: new Set(['bz-review/storage']), writes: 0 };
  const fileAt = (p: string): TFile => Object.assign(new TFile(), { path: p });
  const app = {
    vault: {
      getAbstractFileByPath: (p: string) => {
        if (fake.files.has(p)) return fileAt(p);
        if (fake.dirs.has(p)) return { path: p, children: [] };
        return null;
      },
      readBinary: async (f: { path: string }) => {
        const b = fake.files.get(f.path);
        if (!b) throw new Error('missing');
        return b.slice().buffer;
      },
      createBinary: async (p: string, data: ArrayBuffer) => {
        fake.files.set(p, new Uint8Array(data.slice(0)));
        fake.writes += 1;
        return fileAt(p);
      },
      createFolder: async (p: string) => {
        fake.dirs.add(p);
      },
      adapter: {
        exists: async (p: string) => fake.files.has(p) || fake.dirs.has(p),
        readBinary: async (p: string) => {
          const b = fake.files.get(p);
          if (!b) throw new Error('missing');
          return b.slice().buffer;
        },
        writeBinary: async (p: string, data: ArrayBuffer) => {
          fake.files.set(p, new Uint8Array(data.slice(0)));
          fake.writes += 1;
        },
      },
    },
  } as unknown as App;
  return { app, fake };
}

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('adoptMediaPath', () => {
  it('把外部图片复制进复习 media 目录，返回复制件路径', async () => {
    const { app, fake } = makeApp();
    fake.files.set('assets/pic.png', bytesOf('PNGDATA'));
    const out = await adoptMediaPath(app, 'assets/pic.png');
    expect(out.startsWith(`${reviewMediaDir()}/`)).toBe(true);
    expect(out.endsWith('-pic.png')).toBe(true);
    expect(fake.files.get(out)).toEqual(bytesOf('PNGDATA'));
    expect(out).not.toBe('assets/pic.png');
  });

  it('同一张图再复制一次：复用已有文件，不重复写盘', async () => {
    const { app, fake } = makeApp();
    fake.files.set('assets/pic.png', bytesOf('PNGDATA'));
    const first = await adoptMediaPath(app, 'assets/pic.png');
    const writes = fake.writes;
    const second = await adoptMediaPath(app, 'assets/pic.png');
    expect(second).toBe(first);
    expect(fake.writes).toBe(writes);
  });

  it('已经在复习目录 / anki-media 下：原样返回', async () => {
    const { app } = makeApp();
    const owned = 'bz-review/storage/anki-media/a.png';
    expect(isOwnedMediaPath(owned)).toBe(true);
    expect(await adoptMediaPath(app, owned)).toBe(owned);
  });

  it('源文件不存在：保留原路径，不抛错', async () => {
    const { app } = makeApp();
    expect(await adoptMediaPath(app, 'assets/gone.png')).toBe('assets/gone.png');
  });
});

describe('adoptCardMedia', () => {
  it('图片、音频、遮挡图一起换成复制件', async () => {
    const { app, fake } = makeApp();
    fake.files.set('assets/a.png', bytesOf('A'));
    fake.files.set('assets/b.mp3', bytesOf('B'));
    fake.files.set('assets/c.png', bytesOf('C'));
    const card = {
      key: 'k',
      bookTitle: 'b',
      text: '',
      media: { images: ['assets/a.png'], audio: 'assets/b.mp3' },
      occlusion: { image: 'assets/c.png', regions: [{ x: 1, y: 2, w: 3, h: 4, label: '' }] },
    } as never;
    const out = await adoptCardMedia(app, card);
    expect(out.media?.images?.[0]).toContain(`${reviewMediaDir()}/`);
    expect(out.media?.audio).toContain(`${reviewMediaDir()}/`);
    expect(out.occlusion?.image).toContain(`${reviewMediaDir()}/`);
    expect(out.occlusion?.regions).toHaveLength(1);
  });

  it('没有媒体字段：原对象返回，不做任何 IO', async () => {
    const { app, fake } = makeApp();
    const card = { key: 'k', bookTitle: 'b', text: 'x' } as never;
    expect(await adoptCardMedia(app, card)).toBe(card);
    expect(fake.writes).toBe(0);
  });
});
