/**
 * 反向卡正反面的取法（review/data.ts 的 reverseSidesOf）
 *
 * 两条路分开钉住：没 AI 草稿就走机械对调（和以前一模一样），
 * 有草稿就用草稿、原卡不动。
 */
import { describe, expect, it } from 'vitest';
import { reverseSidesOf } from '../src/review/data';

describe('机械对调', () => {
  it('正文取原问题，qa 是答案问句互换', () => {
    const s = reverseSidesOf('方鸿渐回国时乘坐的船叫什么名字', '白拉日隆子爵号');
    expect(s.text).toBe('方鸿渐回国时乘坐的船叫什么名字');
    expect(s.q).toBe('白拉日隆子爵号');
    expect(s.a).toBe('方鸿渐回国时乘坐的船叫什么名字');
  });

  it('列表短标题取原答案（截断 40 字）', () => {
    const s = reverseSidesOf('问', '答'.repeat(60));
    expect(s.displayTitle).toHaveLength(40);
  });
});

describe('AI 草稿', () => {
  /* 复习界面揭示时渲染的是 card.text（不是 qa.a）：AI 卡正文必须是新答案，
     否则揭示前后都是同一句问题，答案永远看不到。 */
  it('两面都给了就用草稿：正面 = 新问题，正文 = 新答案', () => {
    const s = reverseSidesOf('问', '答', { q: '《围城》里方鸿渐坐的船叫什么？', a: '白拉日隆子爵号' });
    expect(s.text).toBe('白拉日隆子爵号');
    expect(s.q).toBe('《围城》里方鸿渐坐的船叫什么？');
    expect(s.a).toBe('白拉日隆子爵号');
  });

  it('草稿只有一面就当没给，退回机械对调', () => {
    const s = reverseSidesOf('问', '答', { q: '只有正面', a: '  ' });
    expect(s.text).toBe('问');
    expect(s.q).toBe('答');
  });
});
