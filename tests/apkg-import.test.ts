/**
 * .apkg 整包导入（2026-12-02）。
 *
 * fixture 都是合成数据：没有用户真实内容。覆盖 SQLite 表 b-tree/索引 b-tree、
 * overflow、旧/新 schema、zip 媒体、MarginNote 遮罩 svg、到期日/历史映射。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readSqliteTable, parseColumns } from '../src/review/apkg-sqlite';
import { readApkgPackage, readApkgMedia } from '../src/review/apkg-package';
import {
  buildApkgCards,
  loadApkgMasks,
  parseSvgMasks,
  readApkgCollection,
} from '../src/review/apkg-model';

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

describe('apkg-sqlite：纯 TS 读 SQLite', () => {
  it('读旧 schema 的 notes/cards/revlog，含 overflow 长文本', () => {
    const db = fixture('schema11.anki2');
    const notes = readSqliteTable(db, 'notes');
    const cards = readSqliteTable(db, 'cards');
    const revlog = readSqliteTable(db, 'revlog');
    expect(notes).toHaveLength(4);
    expect(notes[0].guid).toBe('g1');
    expect(String(notes[2].flds).length).toBeGreaterThan(10000);
    expect(String(notes[2].flds)).toContain('长文本');
    expect(cards).toHaveLength(4);
    expect(cards[0].due).toBe(10);
    expect(revlog).toHaveLength(2);
  });

  it('读新 schema 的 notetypes/fields/templates/decks（WITHOUT ROWID）', () => {
    const db = fixture('schema18.anki2');
    expect(readSqliteTable(db, 'notetypes')).toHaveLength(1);
    expect(readSqliteTable(db, 'fields').map((f) => f.name)).toEqual(['Front', 'Back']);
    expect(readSqliteTable(db, 'templates')).toHaveLength(1);
    const decks = readSqliteTable(db, 'decks');
    expect(String(decks[0].name)).toBe('测试牌组\u001f子牌组');
  });

  it('CREATE TABLE 解析跳过约束、保留带引号列名', () => {
    expect(parseColumns('CREATE TABLE "t" ("id" integer, primary key ("id"), [name] text)'))
      .toEqual(['id', 'name']);
  });

  it('Anki 建表 SQL 的列号注释不影响列名', () => {
    expect(
      parseColumns(
        'CREATE TABLE notes (          id              integer primary key,   /* 0 */          guid            text not null,         /* 1 */          flds            text not null          /* 2 */          )',
      ),
    ).toEqual(['id', 'guid', 'flds']);
  });

  it('48 位整数按 6 字节读（serial type 5）', () => {
    const row = readSqliteTable(fixture('int48.anki2'), 't')[0];
    expect(row.big).toBe(1398130163295);
    expect(row.txt).toBe('hello');
  });
});

describe('parseSvgMasks：MarginNote 遮罩还原', () => {
  it('矩形按 viewBox 换算成百分比', () => {
    const out = parseSvgMasks(
      '<svg width="1000" height="500"><g><rect x="100" y="50" width="200" height="100"/></g></svg>',
    );
    expect(out.empty).toBe(false);
    expect(out.regions).toEqual([{ x: 10, y: 10, w: 20, h: 20, label: '' }]);
  });

  it('空壳 svg 不产生区域', () => {
    const out = parseSvgMasks('<svg width="100" height="100"><g><title>Masks</title></g></svg>');
    expect(out.empty).toBe(true);
    expect(out.regions).toHaveLength(0);
  });

  it('path 按外接矩形近似，并标记 approx', () => {
    const out = parseSvgMasks(
      '<svg viewBox="0 0 100 100"><path d="M10 10 L30 10 L30 40 L10 40 Z"/></svg>',
    );
    expect(out.approx).toBe(1);
    expect(out.regions[0]).toMatchObject({ x: 10, y: 10, w: 20, h: 30 });
  });
});

describe('apkg 整包 → bz 卡片', () => {
  it('旧包 + 媒体 + 遮罩 + 排期都能读出来', async () => {
    const pkg = await readApkgPackage(fixture('legacy.apkg'));
    expect(pkg.format).toBe('v1');
    expect(pkg.mediaNames.sort()).toEqual(['pic.jpg', 'pic.png', 'pic.svg']);

    const col = readApkgCollection(pkg.collection);
    expect(col.notes).toHaveLength(4);
    expect(col.decks[0].name).toBe('测试牌组::子牌组');
    expect(col.stats.images).toBe(1);
    expect(col.stats.svgs).toBe(1);
    expect(col.stats.maskRegions).toBe(0);

    await loadApkgMasks(pkg, col);
    expect(col.stats.maskImages).toBe(1);
    expect(col.stats.maskRegions).toBe(2);

    const cards = buildApkgCards(col, { keepMasks: true, keepProgress: true });
    expect(cards.map((c) => c.syntax).sort()).toEqual(['cloze', 'occlusion', 'qa', 'qa']);
    const qa = cards.find((c) => c.card.key === 'anki:guid:g1');
    expect(qa?.schedule?.totalReviews).toBe(5);
    expect(qa?.schedule?.reviewHistory).toHaveLength(2);
    expect(qa?.schedule?.nextReviewDate).toBe(new Date((1767225600 + 10 * 86400) * 1000).toISOString());

    const occ = cards.find((c) => c.syntax === 'occlusion');
    expect(occ?.card.occlusion?.regions).toHaveLength(2);
    expect(occ?.card.text).toBe('图片备注');

    const noMask = buildApkgCards(col, { keepMasks: false, keepProgress: false });
    expect(noMask.find((c) => c.card.key === 'anki:guid:g4')?.syntax).toBe('media');
    expect(noMask.find((c) => c.card.key === 'anki:guid:g1')?.schedule).toBeUndefined();
  });

  it('v2 包选 collection.anki21，不读 decoy anki2', async () => {
    const pkg = await readApkgPackage(fixture('v2.apkg'));
    expect(pkg.format).toBe('v2');
    const col = readApkgCollection(pkg.collection);
    expect(col.notes).toHaveLength(4);
  });

  it('v3 包（collection.anki21b）直接读，zstd 解出 SQLite 与媒体', async () => {
    const pkg = await readApkgPackage(fixture('modern.apkg'));
    expect(pkg.format).toBe('v3');
    expect(pkg.mediaNames).toEqual(['pic.jpg']);

    const col = readApkgCollection(pkg.collection);
    expect(col.notes).toHaveLength(4);
    expect(col.decks[0].name).toBe('测试牌组::子牌组');

    const media = await readApkgMedia(pkg, 'pic.jpg');
    expect(media).not.toBeNull();
    expect(Array.from(media!.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it('不是 zip 的文件报 badZip，给用户看人话', async () => {
    await expect(readApkgPackage(new Uint8Array([1, 2, 3]))).rejects.toMatchObject({ code: 'badZip' });
  });
});
