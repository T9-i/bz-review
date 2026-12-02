import { describe, expect, it } from 'vitest';
import { announcementExpired, parseBzrAnnouncement, parseQqGroup } from '../src/review/ui/bzr-data';

describe('公告与群号（2026-12-02）', () => {
  it('公告四类块都保留；http 图片与非 https 链接丢掉', () => {
    const a = parseBzrAnnouncement({
      id: 'ann-1',
      until: '2026-12-02',
      blocks: [
        { type: 'text', text: { zh: '你好', en: 'Hi' } },
        { type: 'image', src: 'https://cdn.example.com/a.png' },
        { type: 'image', src: 'http://cdn.example.com/a.png' },
        { type: 'link', text: { zh: '看这里', en: 'Here' }, href: 'https://example.com/x' },
        { type: 'link', text: { zh: '坏链', en: 'Bad' }, href: 'javascript:alert(1)' },
        { type: 'video', href: 'https://cdn.example.com/a.mp4' },
      ],
    });
    expect(a).not.toBeNull();
    expect(a!.blocks.map((b) => b.type)).toEqual(['text', 'image', 'link', 'video']);
  });

  it('公告标题和摘要可选；中英缺一边就丢掉，老公告不受影响', () => {
    const a = parseBzrAnnouncement({
      id: 'ann-title',
      title: { zh: '标题', en: 'Title' },
      summary: { zh: '只有中文' },
      blocks: [{ type: 'text', text: { zh: '你好', en: 'Hi' } }],
    });
    expect(a?.title).toEqual({ zh: '标题', en: 'Title' });
    expect(a?.summary).toBeUndefined();

    const old = parseBzrAnnouncement({
      id: 'ann-old',
      blocks: [{ type: 'text', text: { zh: '老公告', en: 'Old' } }],
    });
    expect(old?.title).toBeUndefined();
    expect(old?.summary).toBeUndefined();
    expect(old?.blocks).toHaveLength(1);
  });

  it('截止日当天仍显示，第二天过期', () => {
    const a = parseBzrAnnouncement({
      id: 'ann-2',
      until: '2026-12-02',
      blocks: [{ type: 'text', text: { zh: 'x', en: 'x' } }],
    })!;
    expect(announcementExpired(a, new Date(2026, 11, 2, 23, 59))).toBe(false);
    expect(announcementExpired(a, new Date(2026, 11, 3, 0, 0))).toBe(true);
  });

  it('群号只收 5–12 位数字', () => {
    expect(parseQqGroup('12345678')).toBe('12345678');
    expect(parseQqGroup('1234')).toBe('');
    expect(parseQqGroup('abc12345')).toBe('');
  });
});
