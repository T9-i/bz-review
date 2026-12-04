import { describe, expect, it } from 'vitest';
import { itemBelongsTo, notePathOfItem, renameItemKey } from '../src/review/item-path';

describe('复习条目 ↔ 笔记路径', () => {
  it('整篇钥匙还原成路径', () => {
    expect(notePathOfItem({ filePath: 'note:01-学习/笔记1.md' })).toBe('01-学习/笔记1.md');
  });

  it('选段钥匙还原成路径（去掉 from/to）', () => {
    expect(notePathOfItem({ filePath: 'note:a/b.md:12:48' })).toBe('a/b.md');
  });

  it('旧版裸路径仍认', () => {
    expect(notePathOfItem({ filePath: 'a/b.md' })).toBe('a/b.md');
  });

  it('其他来源的卡不算笔记', () => {
    expect(notePathOfItem({ filePath: 'reader:https://x' })).toBeNull();
    expect(notePathOfItem({ filePath: '' })).toBeNull();
  });

  it('整篇与它的选段都属于同一篇', () => {
    expect(itemBelongsTo({ filePath: 'note:a/b.md' }, 'a/b.md')).toBe(true);
    expect(itemBelongsTo({ filePath: 'note:a/b.md:1:2' }, 'a/b.md')).toBe(true);
    expect(itemBelongsTo({ filePath: 'note:a/c.md' }, 'a/b.md')).toBe(false);
  });

  it('改名保留前缀与选段范围', () => {
    expect(renameItemKey('note:a/b.md', 'a/b.md', 'a/x.md')).toBe('note:a/x.md');
    expect(renameItemKey('note:a/b.md:3:9', 'a/b.md', 'a/x.md')).toBe('note:a/x.md:3:9');
    expect(renameItemKey('a/b.md', 'a/b.md', 'a/x.md')).toBe('a/x.md');
    expect(renameItemKey('note:a/bb.md', 'a/b.md', 'a/x.md')).toBeNull();
  });
});
