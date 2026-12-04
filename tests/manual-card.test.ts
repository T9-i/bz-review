/**
 * 手动创建卡牌的纯逻辑（review/manual-card.ts）
 *
 * 手输文字没有文件路径当钥匙，也没有「回到原文」的出处。这里把几件事钉住：
 *   · 同一段文字必须生成同一个稳定钥匙——重复创建要能被查重拦住，不能每次都像新卡；
 *   · 媒体卡 / 遮挡卡各有自己的前缀，图片顺序与坐标抖动不该算出两个钥匙；
 *   · 空白内容一律不收；正文不再设上限，写多少存多少；
 *   · 上次用的卡型记得住，脏值回文字。
 */
import { describe, expect, it } from 'vitest';
import {
  CREATE_KINDS,
  CREATE_KIND_STORAGE_KEY,
  createKindOf,
  createKindOfCard,
  manualCardKey,
  mediaCardKey,
  normalizeManualText,
  occlusionCardKey,
} from '../src/review/manual-card';

describe('手动创建卡牌 · 稳定钥匙', () => {
  it('同一段文字生成同一个钥匙，首尾空白不影响', () => {
    expect(manualCardKey('减数分裂的三个阶段')).toBe(manualCardKey('减数分裂的三个阶段'));
    expect(manualCardKey('  减数分裂的三个阶段  ')).toBe(manualCardKey('减数分裂的三个阶段'));
  });

  it('不同文字生成不同钥匙', () => {
    expect(manualCardKey('甲')).not.toBe(manualCardKey('乙'));
  });

  it('钥匙带 manual: 前缀，不与笔记/划线卡撞', () => {
    expect(manualCardKey('甲')).toMatch(/^manual:/);
  });
});

describe('媒体卡 / 遮挡卡 · 稳定钥匙', () => {
  it('图片顺序不影响媒体卡钥匙，换一张图就不同', () => {
    const a = mediaCardKey({ images: ['a.png', 'b.png'], audio: '' }, '背面');
    const b = mediaCardKey({ images: ['b.png', 'a.png'], audio: '' }, '背面');
    expect(a).toBe(b);
    expect(mediaCardKey({ images: ['a.png'], audio: '' }, '背面')).not.toBe(a);
    expect(mediaCardKey({ images: ['a.png', 'b.png'], audio: 'c.mp3' }, '背面')).not.toBe(a);
    expect(mediaCardKey({ images: ['a.png', 'b.png'], audio: '' }, '换了背面')).not.toBe(a);
    expect(a).toMatch(/^media:/);
  });

  it('遮挡卡钥匙带 occl: 前缀，坐标两位小数抖动不影响', () => {
    const one = occlusionCardKey({
      image: 'img/cell.png',
      regions: [{ x: 10.004, y: 20, w: 30, h: 15, label: '细胞核' }],
    });
    const two = occlusionCardKey({
      image: 'img/cell.png',
      regions: [{ x: 10, y: 20, w: 30, h: 15, label: '细胞核' }],
    });
    expect(one).toBe(two);
    expect(one).toMatch(/^occl:/);
    expect(occlusionCardKey({
      image: 'img/cell.png',
      regions: [{ x: 10, y: 20, w: 30, h: 15, label: '线粒体' }],
    })).not.toBe(one);
  });
});

describe('创建面板 · 卡型记忆', () => {
  it('三种卡型顺序固定', () => {
    expect([...CREATE_KINDS]).toEqual(['text', 'media', 'occl']);
  });

  it('脏值回文字', () => {
    expect(createKindOf('media')).toBe('media');
    expect(createKindOf('occl')).toBe('occl');
    expect(createKindOf('nope')).toBe('text');
    expect(createKindOf(null)).toBe('text');
  });

  it('读不到 / 存进去都能用固定键', () => {
    expect(createKindOf(null)).toBe('text');
    expect(createKindOf('occl')).toBe('occl');
    expect(CREATE_KIND_STORAGE_KEY).toBe('bzrvCreateKind');
  });
});

describe('手动创建卡牌 · 文字归一', () => {
  it('空白内容不许提交', () => {
    expect(normalizeManualText('').error).toBeTruthy();
    expect(normalizeManualText('   \n  ').error).toBeTruthy();
  });

  it('正常内容去掉首尾空白后原样保留', () => {
    const r = normalizeManualText('  一段要记住的文字  ');
    expect(r.error).toBeUndefined();
    expect(r.text).toBe('一段要记住的文字');
  });

  it('正文不再设上限：超长内容完整保留', () => {
    const raw = '字'.repeat(5000);
    const r = normalizeManualText(raw);
    expect(r.error).toBeUndefined();
    expect(r.text).toBe(raw);
  });
});

describe('创建面板做的卡 · 按类型回到对应页签', () => {
  it('钥匙前缀认出文字 / 媒体 / 遮挡', () => {
    expect(createKindOfCard({ key: 'manual:abc', mode: 'quiz' })).toBe('text');
    expect(createKindOfCard({ key: 'media:abc', mode: 'media' })).toBe('media');
    expect(createKindOfCard({ key: 'occl:abc', mode: 'occlusion' })).toBe('occl');
  });

  it('mode 优先于 manual 前缀（导入卡 / 旧数据）', () => {
    expect(createKindOfCard({ key: 'manual:flight:05', mode: 'media' })).toBe('media');
    expect(createKindOfCard({ key: 'manual:flight:06', mode: 'occlusion' })).toBe('occl');
  });

  it('不是创建面板做的卡返回 null（走划线 / 笔记那条路）', () => {
    expect(createKindOfCard({ key: 'reader:book:1', mode: 'flashcard' })).toBeNull();
    expect(createKindOfCard({ key: 'note:a.md', mode: 'cloze' })).toBeNull();
    expect(createKindOfCard(null)).toBeNull();
  });
});
