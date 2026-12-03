// @vitest-environment jsdom
/**
 * macOS 文件框竞态：窗口 focus 先到、change 还没派发时，不能把已选文件当取消。
 * 这里模拟“只有 focus、没有 change”，确认宽限到点后仍会读文件并进整包导入。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importAnkiFromPicker } from '../src/review/anki-import';
import { startApkgImport } from '../src/review/apkg-import-ui';

vi.mock('../src/review/apkg-import-ui', () => ({
  startApkgImport: vi.fn(async () => {}),
}));
vi.mock('../src/core/notice', () => ({ notice: vi.fn() }));

const pickedFile = (name: string, bytes: Uint8Array) => ({
  name,
  arrayBuffer: async () => bytes.slice().buffer,
});

beforeEach(() => {
  document.body.innerHTML = '';
  (globalThis as { createEl?: unknown }).createEl = (tag: string) => document.createElement(tag);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

describe('Anki 文件选择：macOS focus/change 竞态', () => {
  it('只有 focus、change 未派发时，宽限到点仍会读已选文件', async () => {
    const bytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
    const pending = importAnkiFromPicker({} as never, {} as never);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();

    Object.defineProperty(input!, 'files', {
      configurable: true,
      value: [pickedFile('real.colpkg', bytes)],
    });
    window.dispatchEvent(new Event('focus'));

    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    expect(startApkgImport).toHaveBeenCalledTimes(1);
    const picked = vi.mocked(startApkgImport).mock.calls[0][2];
    expect(picked.name).toBe('real.colpkg');
    expect(picked.bytes).toEqual(bytes);
  });

  it('用户点取消（cancel 事件）时不进导入', async () => {
    const pending = importAnkiFromPicker({} as never, {} as never);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    input!.dispatchEvent(new Event('cancel'));

    await pending;
    expect(startApkgImport).not.toHaveBeenCalled();
  });
});
