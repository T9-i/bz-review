import { describe, expect, it } from 'vitest';
import {
  countRestoreRaw,
  describeRestorePoint,
  formatRestoreTime,
  restoreStampOf,
  sortRestorePoints,
  sourceOf,
  type RestorePoint,
} from '../src/review/backup-history';
import { pickOverLimit } from '../src/review/snapshot';
import { t } from '../src/i18n/strings';

/** 固定「现在」：跨年补年份依赖它，避免结果随跑测试的日期漂移 */
const NOW = new Date(2026, 10, 20, 12, 0, 0);
const pad2 = (n: number): string => String(n).padStart(2, '0');
/** 独立算期望的本地显示（不调被测函数，避免自证）：UTC 戳 → 本地「M月D日 HH:mm:ss」 */
function localText(stamp: string): string {
  const ms = Date.UTC(
    Number(stamp.slice(0, 4)),
    Number(stamp.slice(4, 6)) - 1,
    Number(stamp.slice(6, 8)),
    Number(stamp.slice(9, 11)),
    Number(stamp.slice(11, 13)),
    Number(stamp.slice(13, 15)),
  );
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

describe('恢复点识别', () => {
  it('快照与手动备份各自认得出来，CSV 不认', () => {
    expect(sourceOf('review.20261115-080503.json')).toBe('snapshot');
    expect(sourceOf('review-backup-20261115-080503.json')).toBe('backup');
    expect(sourceOf('review.20261115-080503-2.json')).toBe('snapshot');
    expect(sourceOf('review-backup-20261115-080503.csv')).toBeNull();
    expect(sourceOf('随手放的.json')).toBeNull();
  });

  it('排序键从文件名取，不猜别的东西', () => {
    expect(restoreStampOf('review.20261115-080503.json')).toBe('20261115-080503');
    expect(restoreStampOf('review-backup-20261115-080503.json')).toBe('20261115-080503');
    expect(restoreStampOf('review.json')).toBeNull();
  });

  it('时间戳显示成本地时间（P10：不再标 UTC，凌晨不会看错日期）', () => {
    expect(formatRestoreTime('20261115-080503', NOW)).toBe(localText('20261115-080503'));
    expect(formatRestoreTime('20261115-080503', NOW)).not.toContain('UTC');
    expect(formatRestoreTime('乱七八糟')).toBe('乱七八糟');
  });
});

describe('恢复点清单', () => {
  const pt = (name: string, stamp: string, count: number | null, source: 'snapshot' | 'backup' = 'snapshot'): RestorePoint => ({
    name,
    path: `${source}/${name}`,
    source,
    stamp,
    count,
  });

  it('按时间倒序，同一秒快照在前', () => {
    const got = sortRestorePoints([
      pt('old', '20261110-090000', 2, 'backup'),
      pt('snap', '20261115-080503', 7),
      pt('bak', '20261115-080503', 7, 'backup'),
    ]);
    expect(got.map((x) => x.name)).toEqual(['snap', 'bak', 'old']);
  });

  it('人话描述带本地时间、来源和条数，读不出条数时说未知（S2：走 i18n）', () => {
    const snap = pt('review.20261115-080503.json', '20261115-080503', 7);
    expect(describeRestorePoint(snap, NOW)).toBe(
      `${t('backup.localTime', { time: localText('20261115-080503') })} · ${t('backup.kindSnapshot')} · ${t('backup.countItems', { n: 7 })}`
    );
    const bak = pt('review-backup-20261115-080503.json', '20261115-080503', null, 'backup');
    expect(describeRestorePoint(bak, NOW)).toContain(t('backup.countUnknown'));
    expect(describeRestorePoint(bak, NOW)).not.toContain('UTC');
  });

  it('数条目：裸数组、导出壳都认，坏档给 null', () => {
    expect(countRestoreRaw('[{"id":"a"},{"id":"b"}]')).toBe(2);
    expect(countRestoreRaw(JSON.stringify({ plugin: 'bz-review', schema: 2, items: [{ id: 'a' }] }))).toBe(1);
    expect(countRestoreRaw('这不是 JSON')).toBeNull();
  });
});

describe('保留份数裁剪', () => {
  it('超出份数的旧份被挑出来删，认不出时间戳的不动', () => {
    const names = [
      'review.20261110-090000.json',
      'review.20261111-090000.json',
      'review.20261112-090000.json',
      '随手放的.json',
    ];
    expect(pickOverLimit(names, 2)).toEqual(['review.20261110-090000.json']);
    expect(pickOverLimit(names, 10)).toEqual([]);
    expect(pickOverLimit(names, 0)).toEqual([]);
  });
});
