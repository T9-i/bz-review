import { describe, expect, it } from 'vitest';
import { CARD_MODES, isCardMode } from '../src/review/card-mode';
import { CARD_MODE_LABELS, CARD_MODE_META, cardModeLabel } from '../src/review/card-mode-meta';
import { normalizeCardInput } from '../src/review/card-input';

describe('媒体卡与图片遮挡的模式登记', () => {
  it('两种新模式都在合法列表与界面候选里', () => {
    expect(CARD_MODES).toContain('media');
    expect(CARD_MODES).toContain('occlusion');
    expect(isCardMode('media')).toBe(true);
    expect(isCardMode('occlusion')).toBe(true);
    expect(CARD_MODE_LABELS.some((m) => m.value === 'media')).toBe(true);
    expect(CARD_MODE_LABELS.some((m) => m.value === 'occlusion')).toBe(true);
  });

  it('名字查得到（全量元数据含两种模式）', () => {
    expect(cardModeLabel('media')).toBe('媒体卡');
    expect(cardModeLabel('occlusion')).toBe('图片遮挡');
    expect(CARD_MODE_META.find((m) => m.value === 'media')?.hidden).toBeFalsy();
    expect(CARD_MODE_META.find((m) => m.value === 'occlusion')?.hidden).toBeFalsy();
  });
});

describe('媒体数据归一', () => {
  it('mode 与 media/occlusion 字段从外部输入原样保留', () => {
    const mediaCard = normalizeCardInput({
      key: 'k1',
      text: '原文',
      mode: 'media',
      media: { images: ['img/a.png'], audio: 'audio/b.mp3' },
    } as never, 1000);
    expect(mediaCard?.mode).toBe('media');
    expect(mediaCard?.media?.images).toEqual(['img/a.png']);
    expect(mediaCard?.media?.audio).toBe('audio/b.mp3');

    const occlCard = normalizeCardInput({
      key: 'k2',
      text: '原文',
      mode: 'occlusion',
      occlusion: { image: 'img/map.png', regions: [{ x: 10, y: 20, w: 30, h: 15, label: '长江' }] },
    } as never, 1000);
    expect(occlCard?.mode).toBe('occlusion');
    expect(occlCard?.occlusion?.regions[0].label).toBe('长江');
  });

  it('媒体卡空正文仍不收（媒体也救不了一张白纸卡）', () => {
    expect(normalizeCardInput({ key: 'k', text: '', mode: 'media' } as never)).toBeNull();
  });

  it('遮挡卡可以没有正文——内容就是图 + 区域', () => {
    const card = normalizeCardInput({
      key: 'occl-1',
      text: '',
      mode: 'occlusion',
      occlusion: {
        image: 'img/cell.png',
        regions: [{ x: 40, y: 42, w: 20, h: 11, label: '细胞核' }],
      },
    } as never, 1000);
    expect(card).not.toBeNull();
    expect(card?.text).toBe('');
    expect(card?.occlusion?.image).toBe('img/cell.png');
    expect(card?.occlusion?.regions).toHaveLength(1);
  });

  it('媒体卡正面提示原样收下（揭示前要显示的那句话）', () => {
    const card = normalizeCardInput({
      key: 'k3',
      text: '背面说明',
      mode: 'media',
      media: { images: ['img/a.png'] },
      frontHint: '  听一遍，说出这是哪个结构  ',
    } as never, 1000);
    expect(card?.frontHint).toBe('听一遍，说出这是哪个结构');
    expect(normalizeCardInput({
      key: 'k4', text: '背面', mode: 'media', media: { images: ['a.png'] }, frontHint: '   ',
    } as never)?.frontHint).toBeUndefined();
  });

  it('遮挡区域按百分比校验：越界 / 零宽高 / 非数字的块丢掉', () => {
    const card = normalizeCardInput({
      key: 'occl-2',
      text: '',
      mode: 'occlusion',
      occlusion: {
        image: 'img/cell.png',
        regions: [
          { x: 10, y: 20, w: 30, h: 15, label: '好' },
          { x: -5, y: 20, w: 30, h: 15, label: '越界' },
          { x: 10, y: 20, w: 0, h: 15, label: '零宽' },
          { x: 'x', y: 20, w: 30, h: 15, label: '非数字' },
          { x: 90, y: 20, w: 30, h: 15, label: '右越界' },
          { x: 10, y: 90, w: 20, h: 20, label: '下越界' },
        ],
      },
    } as never, 1000);
    expect(card?.occlusion?.regions.map((r) => r.label)).toEqual(['好']);
  });

  it('只有空区域 / 没有图片的遮挡卡不收', () => {
    expect(normalizeCardInput({
      key: 'k', text: '', mode: 'occlusion',
      occlusion: { image: 'img/a.png', regions: [] },
    } as never)).toBeNull();
    expect(normalizeCardInput({
      key: 'k', text: '', mode: 'occlusion',
      occlusion: { image: '', regions: [{ x: 1, y: 2, w: 3, h: 4, label: 'x' }] },
    } as never)).toBeNull();
  });
});
