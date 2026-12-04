/**
 * 图片遮挡创建画布的默认块几何
 *
 * 手机上的长图是这次反馈的核心：默认块必须落在当前看到的中心，尺寸按可见
 * 范围走，不能按整张图的百分比给一个「大半屏」的框。这里把口径钉住。
 */
import { describe, expect, it } from 'vitest';
import { defaultRegionSize, regionAtPoint, regionAtViewport, resizeOcclBox, visibleCenter } from '../src/review/occl-layout';

/** 手机上 700×4000 的图，显示宽度 322，滚动窗口高 482 */
const TALL = { left: 33, top: -632.55, width: 322, height: 1842 };
const VIEW = { left: 33, top: 135, width: 322, height: 482 };

describe('遮挡创建 · 长图默认块', () => {
  it('落在当前可见区域中心，而不是整图顶部', () => {
    const center = visibleCenter(TALL, VIEW);
    expect(center.x).toBeCloseTo(50, 1);
    expect(center.y).toBeGreaterThan(50);
    expect(center.y).toBeLessThan(60);

    const box = regionAtViewport(TALL, VIEW);
    expect(box.x).toBeCloseTo(35, 1);
    expect(box.y).toBeGreaterThan(45);
    expect(box.y + box.h).toBeLessThan(60);
  });

  it('长图上的高度不会按 14% 整图给，避免一块盖掉大半屏', () => {
    const { w, h } = defaultRegionSize(TALL, VIEW);
    expect(w).toBe(30);
    expect(h).toBeGreaterThan(3);
    expect(h).toBeLessThan(10);
  });

  it('普通方图仍然给一个看得清、拖得动的块', () => {
    const canvas = { left: 0, top: 0, width: 322, height: 322 };
    const view = { left: 0, top: 0, width: 322, height: 482 };
    const box = regionAtViewport(canvas, view);
    expect(box).toEqual({ x: 35, y: 40, w: 30, h: 20 });
  });

  it('画布完全滚出窗口时退回稳定位置，不产生 NaN', () => {
    const canvas = { left: 0, top: 0, width: 322, height: 322 };
    const view = { left: 0, top: 500, width: 322, height: 300 };
    expect(visibleCenter(canvas, view)).toEqual({ x: 50, y: 40 });
    expect(regionAtViewport(canvas, view)).toEqual({ x: 35, y: 30, w: 30, h: 20 });
  });

  it('点按位置加块时中心跟随手指，并夹在画布内', () => {
    const canvas = { left: 0, top: 0, width: 322, height: 1842 };
    const view = { left: 0, top: 0, width: 322, height: 482 };
    const box = regionAtPoint(canvas, view, 95, 97);
    expect(box.x + box.w).toBeLessThanOrEqual(100);
    expect(box.y + box.h).toBeLessThanOrEqual(100);
    expect(box.x).toBeCloseTo(70, 1);
  });
});

describe('遮挡创建 · 鼠标拖边/角缩放', () => {
  const origin = { x: 20, y: 20, w: 30, h: 20 };

  it('左上角同时改位置和尺寸', () => {
    expect(resizeOcclBox(origin, 'nw', 10, 5)).toEqual({ x: 30, y: 25, w: 20, h: 15 });
  });

  it('右下角只改尺寸，不挪位置', () => {
    expect(resizeOcclBox(origin, 'se', 20, 10)).toEqual({ x: 20, y: 20, w: 50, h: 30 });
  });

  it('拖左边时右边固定', () => {
    expect(resizeOcclBox(origin, 'w', -8, 0)).toEqual({ x: 12, y: 20, w: 38, h: 20 });
  });

  it('不设最大宽高限制，可以一直拖到画布边界', () => {
    expect(resizeOcclBox(origin, 'se', 200, 200)).toEqual({ x: 20, y: 20, w: 80, h: 80 });
  });

  it('拖出画布时守住边界，最小只留 0.06%', () => {
    const tiny = resizeOcclBox(origin, 'se', -20, 0);
    expect(tiny.w).toBe(10);
    expect(tiny.h).toBe(20);
    expect(resizeOcclBox(origin, 'w', 100, 0)).toEqual({ x: 49.94, y: 20, w: 0.06, h: 20 });
    expect(resizeOcclBox(origin, 'n', 0, -100)).toEqual({ x: 20, y: 0, w: 30, h: 40 });
  });
});
