/**
 * 统计页分页（2026-12-02）
 *
 * 用户口径：统计页做成 bz Reader 统计页那种横向分页，成就并进统计当第五页。
 * 这里钉住顺序、脏值回落与「记住上次分页」的存取。
 */
import { describe, expect, it } from 'vitest';
import {
  STATS_TABS,
  STATS_TAB_STORAGE_KEY,
  statsTabOf,
} from '../src/review/stats-tabs';

describe('统计分页', () => {
  it('顺序固定：概览 / 时间 / 记忆 / 内容 / 成就', () => {
    expect([...STATS_TABS]).toEqual(['overview', 'time', 'memory', 'content', 'achv']);
  });

  it('脏值一律回概览，不会送出一个不存在的页', () => {
    expect(statsTabOf('time')).toBe('time');
    expect(statsTabOf('achv')).toBe('achv');
    expect(statsTabOf('')).toBe('overview');
    expect(statsTabOf('achv ')).toBe('achv');
    expect(statsTabOf('nope')).toBe('overview');
    expect(statsTabOf(null)).toBe('overview');
    expect(statsTabOf(42)).toBe('overview');
  });

  it('记忆键固定（调用方用 App#loadLocalStorage / saveLocalStorage 存取）', () => {
    expect(STATS_TAB_STORAGE_KEY).toBe('bzrvStatsTab');
  });
});
