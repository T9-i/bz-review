import { describe, expect, it } from 'vitest';
import { chromeBottomOverlap } from '../src/core/ui/bottom-gap';

/**
 * 手机导航栏 / 桌面状态栏浮在内容上，面板底边要给它们让位。
 * 2026-12-02 用户截图：Android 复习主页「累计/连续」上方无空白、下方空一大截——
 * 原因是 CSS 既写了 56px 又写了 92px，让了两遍。这里按「面板底边 − 浮层顶边」
 * 直接量重叠，量到多少让多少。
 */
describe('chromeBottomOverlap', () => {
  it('按面板底边与浮层顶边的重叠让位（含安全区）', () => {
    expect(chromeBottomOverlap(844, 760)).toBe(84);
    expect(chromeBottomOverlap(800, 765)).toBe(35);
    expect(chromeBottomOverlap(844.4, 760.2)).toBe(84);
  });

  it('浮层不在 / 面板没伸到浮层下面：不让位', () => {
    expect(chromeBottomOverlap(700, 765)).toBe(0);
    expect(chromeBottomOverlap(800, null)).toBe(0);
    expect(chromeBottomOverlap(null, 765)).toBe(0);
    expect(chromeBottomOverlap(800, Number.NaN)).toBe(0);
  });

  it('量到异常大的值也夹在上限内，不凭空吃掉整页', () => {
    expect(chromeBottomOverlap(2000, 0)).toBe(160);
    expect(chromeBottomOverlap(2000, 0, 90)).toBe(90);
  });
});
