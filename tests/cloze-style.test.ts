/**
 * 挖空卡的两种复习形态（2026-12-01）
 *
 * 用户口径：挖空卡可以在设置里自由切换「填空」还是「遮掩」。
 * 这里钉住取值归一：只认 `veil`，其余一律按填空（老行为），
 * 一个拼错的设置不能把整组挖空卡变成谁也看不懂的形态。
 */
import { describe, expect, it } from 'vitest';
import { clozeStyleOf } from '../src/review/card-prompt';

describe('挖空卡复习形态', () => {
  it('设置里选了遮掩 → 遮掩', () => {
    expect(clozeStyleOf('veil')).toBe('veil');
  });

  it('没设过 / 填空题 → 填空（默认，老行为）', () => {
    expect(clozeStyleOf(undefined)).toBe('input');
    expect(clozeStyleOf(null)).toBe('input');
    expect(clozeStyleOf('')).toBe('input');
    expect(clozeStyleOf('input')).toBe('input');
  });

  it('脏值按填空，不让拼错的设置改变整组卡', () => {
    expect(clozeStyleOf('Veil')).toBe('input');
    expect(clozeStyleOf('mask')).toBe('input');
    expect(clozeStyleOf(1)).toBe('input');
    expect(clozeStyleOf({ style: 'veil' })).toBe('input');
  });
});
