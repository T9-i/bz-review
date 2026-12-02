// @vitest-environment jsdom
/**
 * 长列表窗口（2026-12-02）
 *
 * 一万张卡进队列 / 管理器时，首屏只能画一批，剩下靠哨兵续画；
 * 这里钉住「首屏不是全量」与「哨兵存在」两条，防止以后又把
 * renderFirst 丢掉、退回一次性全画。
 */
import { describe, expect, it } from 'vitest';
import { managerViewHtml, queueViewHtml } from '../src/review/render';
import { AutoList } from '../src/core/ui/autolist';
import type { ReviewItem } from '../src/review/data';

function item(i: number): ReviewItem {
  return {
    id: `id-${i}`,
    filePath: `notes/${i}.md`,
    name: `笔记 ${i}`,
    kind: 'note',
    nextReviewDate: '2026-01-01T00:00:00.000Z',
    stability: 10,
    difficulty: 4,
    stage: 9,
    reviewHistory: [],
  } as unknown as ReviewItem;
}

const ITEMS = Array.from({ length: 10_000 }, (_, i) => item(i));

function count(html: string, token: string): number {
  return html.split(token).length - 1;
}

describe('队列 / 管理器 · 首屏窗口', () => {
  it('队列一万条只画前几批，不是一万张 DOM', () => {
    const html = queueViewHtml(ITEMS, { renderFirst: 60, now: Date.now() });
    expect(count(html, 'class="bzrv-q-card')).toBeLessThanOrEqual(360);
    expect(html).toContain('data-q-sentinel');
    expect(html.length).toBeLessThan(1_000_000);
  });

  it('管理器一万条只画 60 行 + 哨兵', () => {
    const html = managerViewHtml(ITEMS, { renderFirst: 60, now: Date.now() });
    expect(count(html, 'class="bzrv-mgr-row"')).toBe(60);
    expect(html).toContain('data-mgr-sentinel');
    expect(html.length).toBeLessThan(1_000_000);
  });

  it('未传 renderFirst 时保持全量（测试 / 导出路径不突变）', () => {
    const html = managerViewHtml(ITEMS.slice(0, 3), { now: Date.now() });
    expect(count(html, 'class="bzrv-mgr-row"')).toBe(3);
    expect(html).not.toContain('data-mgr-sentinel');
  });
});

describe('AutoList · 只追加不清空', () => {
  it('从 start 处续画一批，start 递增', () => {
    const host = document.createElement('div');
    const sentinel = document.createElement('div');
    host.appendChild(sentinel);
    const calls: Array<[number, number]> = [];
    const auto = new AutoList<number>({
      host,
      sentinel,
      items: Array.from({ length: 250 }, (_, i) => i),
      start: 100,
      batch: 50,
      root: null,
      render: (batch, start) => calls.push([start, batch.length]),
    });
    auto.loadMore();
    auto.loadMore();
    expect(calls).toEqual([
      [100, 50],
      [150, 50],
    ]);
    expect(auto.count).toBe(200);
    auto.destroy();
  });

  it('已画完时 loadMore 不再回调', () => {
    const host = document.createElement('div');
    const sentinel = document.createElement('div');
    host.appendChild(sentinel);
    let n = 0;
    const auto = new AutoList<number>({
      host,
      sentinel,
      items: [1, 2, 3],
      start: 3,
      root: null,
      render: () => {
        n += 1;
      },
    });
    auto.loadMore();
    expect(n).toBe(0);
  });
});
