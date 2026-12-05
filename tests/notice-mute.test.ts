// @vitest-environment jsdom
/**
 * 会话静音（core/notice.ts beginNoticeMute）。
 *
 * 卡片复习 / 做题冲刺进行中不能弹普通 toast——手机底部会盖住评级按钮；
 * 但保存失败这类错误/警告必须放行，否则丢卡没人知道。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { beginNoticeMute, cleanupNotices, notify } from '../src/core/notice';

const visible = (): number => document.querySelectorAll('.bzrv-notice').length;

beforeEach(() => {
  cleanupNotices();
  document.body.innerHTML = '';
  // notice.ts 里的空操作句柄用 Obsidian 全局 createDiv / createSpan
  (globalThis as { createDiv?: unknown }).createDiv = () => document.createElement('div');
  (globalThis as { createSpan?: unknown }).createSpan = () => document.createElement('span');
});

afterEach(() => {
  cleanupNotices();
});

describe('beginNoticeMute', () => {
  it('静音普通通知，错误/警告照常弹出', () => {
    const release = beginNoticeMute();
    notify('普通成功', { type: 'success' });
    notify('普通信息', { type: 'info' });
    expect(visible()).toBe(0);

    notify('保存失败', { type: 'error' });
    notify('数据异常', { type: 'warning' });
    expect(visible()).toBe(2);
    release();
  });

  it('释放后恢复弹通知', () => {
    const release = beginNoticeMute();
    notify('静音中', { type: 'success' });
    expect(visible()).toBe(0);

    release();
    notify('恢复后', { type: 'success' });
    expect(visible()).toBe(1);
  });

  it('进入静音先收起屏上旧 toast', () => {
    notify('上一轮残留', { type: 'success' });
    expect(visible()).toBe(1);
    const release = beginNoticeMute();
    // hideNow 走 200ms 退出动画，节点先挂 leaving 类，随后移除
    expect(document.querySelector('.bzrv-notice--leaving')).not.toBeNull();
    // 释放，避免 token 泄漏到下一个用例（模块级 Set 不会随 DOM 清理重置）
    release();
  });

  it('多会话叠加时，最后一个释放才恢复', () => {
    const a = beginNoticeMute();
    const b = beginNoticeMute();
    a();
    notify('还有一个会话', { type: 'success' });
    expect(visible()).toBe(0);
    b();
    notify('全部结束', { type: 'success' });
    expect(visible()).toBe(1);
  });
});
