import { describe, expect, it } from 'vitest';
import { keyboardInsetFrom } from '../src/core/viewport';

/*
 * 软键盘 inset 的三条真实路径（2026-12-04）：
 * - iOS：innerHeight 不变，visualViewport 缩短；
 * - iOS 键盘把可视区上推：offsetTop 也要扣掉；
 * - Android resize-content：innerHeight 与 visualViewport 同步缩短。
 * 公式错了会双抬抽屉（底部留一条键盘高的空白）或把输入框压在键盘下面。
 */
describe('软键盘 inset', () => {
  it('iOS：布局 844 / 可视 544 / 未上推 = 300', () => {
    expect(keyboardInsetFrom(844, 544, 0)).toBe(300);
  });

  it('iOS 可视区上推 100：抽屉底边跟可视底边（644）对齐，inset = 200', () => {
    /* 可视底边 = offsetTop + visualHeight = 644；布局底 844 - 644 = 200 */
    expect(keyboardInsetFrom(844, 544, 100)).toBe(200);
  });

  it('Android resize-content：布局与可视同步缩到 544 = 0（不双抬）', () => {
    expect(keyboardInsetFrom(544, 544, 0)).toBe(0);
  });

  it('键盘收起 / 地址栏抖动导致可视区高于布局：夹到 0，不出现负 bottom', () => {
    expect(keyboardInsetFrom(844, 900, 0)).toBe(0);
    expect(keyboardInsetFrom(844, 844, 0)).toBe(0);
  });

  it('异常数值不抛错：非法高度按 0，非法 offset 按 0', () => {
    expect(keyboardInsetFrom(Number.NaN, 544, 0)).toBe(0);
    expect(keyboardInsetFrom(844, 544, Number.NaN)).toBe(300);
  });
});
