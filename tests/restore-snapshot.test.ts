/**
 * 撤销评级快照：条目在评级后改过文件名时，撤销仍要落到同一条上。
 *
 * 真机复现（2026-12-03）：评「今日到期」→ 改名 → 点撤销，提示
 * 「这一条已经不在了，撤销不了」。原因是 restoreSnapshot 先按快照里的
 * 旧 filePath 查条目；身份字段虽然不回写，查找却已经落空。
 */
import { describe, expect, it } from 'vitest';
import { applyReviewSnapshot } from '../src/review/data';

function item(over: Record<string, unknown> = {}): any {
  return {
    id: 'review_a',
    filePath: '笔记/a.md',
    name: 'a',
    totalReviews: 1,
    nextReviewDate: '2026-12-01T00:00:00.000Z',
    ...over,
  };
}

describe('applyReviewSnapshot：改名后撤销', () => {
  it('优先按 id 命中，旧路径不会把条目判成已删除', () => {
    const current = item({ filePath: '笔记/a-改名.md', name: 'a-改名', totalReviews: 2 });
    const snapshot = item({ filePath: '笔记/a.md', name: 'a', totalReviews: 1, nextReviewDate: '2026-12-09T00:00:00.000Z' });
    const got = applyReviewSnapshot([current], '笔记/a.md', snapshot);
    expect(got).not.toBeNull();
    expect(got!.filePath).toBe('笔记/a-改名.md');
    expect(got!.name).toBe('a-改名');
    expect(got!.totalReviews).toBe(1);
    expect(got!.nextReviewDate).toBe('2026-12-09T00:00:00.000Z');
  });

  it('快照没有 id 时退回按 filePath 命中（老撤销栈）', () => {
    const current = item();
    const got = applyReviewSnapshot([current], '笔记/a.md', { totalReviews: 9 });
    expect(got).not.toBeNull();
    expect(got!.totalReviews).toBe(9);
  });

  it('id 和路径都对不上时返回 null，不误改别的条目', () => {
    const got = applyReviewSnapshot([item()], '笔记/gone.md', { id: 'review_gone', totalReviews: 9 });
    expect(got).toBeNull();
  });
});
