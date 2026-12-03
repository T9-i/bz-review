// @vitest-environment jsdom
/**
 * Anki 整包导入设置屏：长牌组与底栏的回归。
 *
 * 真实用户场景：97 个牌组时，牌组列表会把遮罩/进度/归属推得很远；改一个选项
 * 又整屏重绘，滚动条回顶。这里锁住两条结构约束：
 *   1. 底栏是弹窗的直接子项，不在滚动内容里；
 *   2. 选项改动不替换整棵 .bzrv-apkg，牌组列表节点保持原对象。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readApkgCollection } from '../src/review/apkg-model';
import { openSetup } from '../src/review/apkg-import-ui';

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(resolve(process.cwd(), 'tests/fixtures', name)));

beforeEach(() => {
  document.body.innerHTML = '';
  const make = (tag: string, opts?: { cls?: string; text?: string }): HTMLElement => {
    const el = document.createElement(tag);
    if (opts?.cls) el.className = opts.cls;
    if (opts?.text) el.textContent = opts.text;
    return el;
  };
  (globalThis as { createEl?: unknown }).createEl = make;
  (globalThis as { createDiv?: unknown }).createDiv = () => make('div');
  (globalThis as { createSpan?: unknown }).createSpan = () => make('span');
  (HTMLElement.prototype as unknown as {
    createSpan: (opts?: { cls?: string; text?: string }) => HTMLElement;
  }).createSpan = function createSpan(opts?: { cls?: string; text?: string }): HTMLElement {
    return make('span', opts);
  };
  /* jsdom 没有 IntersectionObserver / rAF：给 AutoList 一个不会自动翻页的空壳。 */
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
    observe(): void {}
    disconnect(): void {}
  };
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame;
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Anki 导入设置屏：长牌组不把底栏推走', () => {
  it('底栏独立于滚动区，改选项不重建牌组列表', async () => {
    const collection = fixture('schema11.anki2');
    const col = readApkgCollection(collection);
    const pkg = {
      format: 'v1' as const,
      collection,
      media: new Map(),
      mediaNames: [],
      bytes: collection,
    };
    const decks = Array.from({ length: 97 }, (_, i) => ({
      id: i + 1,
      name: `牌组 ${i + 1}`,
      count: 1,
    }));
    const state = {
      app: {},
      dm: {},
      pkg,
      col: { ...col, decks },
      name: 'real.colpkg',
      selected: new Set(decks.map((d) => d.id)),
      keepMasks: true,
      keepProgress: true,
      placement: 'original' as const,
      mergeName: '',
    };

    openSetup(state as never);

    const root = document.querySelector<HTMLElement>('.bzrv-apkg');
    const body = root?.querySelector<HTMLElement>('.bzrv-apkg-body');
    const actions = root?.querySelector<HTMLElement>('.bzrv-apkg-actions');
    expect(root).not.toBeNull();
    expect(body).not.toBeNull();
    expect(actions).not.toBeNull();
    expect(actions!.parentElement).toBe(root);
    expect(body!.contains(actions!)).toBe(false);

    const deckScroll = body!.querySelector<HTMLElement>('.bzrv-apkg-deck-scroll');
    expect(deckScroll).not.toBeNull();
    expect(deckScroll!.querySelector('[data-deck-sentinel]')).not.toBeNull();

    /* 三张设置卡在牌组滚动区外，底栏再单独固定在滚动区外。 */
    const settings = body!.querySelector<HTMLElement>('.bzrv-apkg-settings');
    expect(settings).not.toBeNull();
    expect(settings!.querySelectorAll('.bzrv-apkg-setting')).toHaveLength(3);
    expect(deckScroll!.contains(settings)).toBe(false);
    expect(settings!.querySelector('[data-setting="mask"]')).not.toBeNull();
    expect(settings!.querySelector('[data-setting="progress"]')).not.toBeNull();
    expect(settings!.querySelector('[data-setting="place"]')).not.toBeNull();

    const hostBefore = body!.querySelector('[data-deck-host]');
    const merge = root!.querySelector<HTMLElement>('[data-act="apkg-place"][data-value="merge"]');
    merge?.click();

    expect(root!.isConnected).toBe(true);
    expect(body!.querySelector('[data-deck-host]')).toBe(hostBefore);
    expect(document.querySelector('.bzrv-apkg')).toBe(root);
    expect(root!.querySelector('[data-act="apkg-merge"]')).not.toBeNull();
    expect(root!.querySelector('[data-setting="place"]')!.textContent).toContain('合并');
  });
});
