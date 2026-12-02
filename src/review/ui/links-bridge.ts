/* 照搬 reader 的对外链接与外链打开方式，地址换成 bz-review 自己的 */
import { notice } from '../../core/notice';
import { REPO_SLUG } from '../../core/remote-base';
import { currentQqGroupNumber } from './bzr-data';

/** 本插件自己的仓库：关于条、Star、更新日志图标都指这里 */
export const REVIEW_REPO_URL = 'https://github.com/yeshimei/bz-review';
/** bz 主仓：反馈条目里的 issue 号开在主仓，不能跟着 Review 一起改 */
export const BZ_REPO_URL = `https://github.com/${REPO_SLUG}`;
/**
 * 视频教程地址（2026-11-20 留空占位，2026-12-01 填上正式地址）。
 *
 * 空态、设置关于条、更新日志页脚三处入口共用这一个常量，改这里三处同时生效。
 * 地址为空 = 还没发布，点入口只弹一句「还在制作中」，不跳浏览器；有地址就走系统浏览器。
 */
export const VIDEO_TUTORIAL_URL = 'https://www.bilibili.com/video/BV1p31ozwE2v';

/**
 * 打开视频教程（空态 / 设置关于条 / 更新日志页脚共用）。
 * 地址为空 = 还没发布，弹通知；有地址就照旧走系统浏览器。
 */
export function openVideoTutorial(): void {
  if (!VIDEO_TUTORIAL_URL) {
    notice('视频教程还在制作中，做好后会在这里更新', 'info');
    return;
  }
  openExternalUrl(VIDEO_TUTORIAL_URL);
}

export { currentQqGroupNumber };

/** 桌面优先 Electron shell，移动端退回 window.open（与 reader 逐字同口径） */
export function openExternalUrl(url: string): void {
  if (!url) return;
  try {
    const req = (window as unknown as { require?: (m: string) => unknown }).require;
    const electron = req?.('electron') as { shell?: { openExternal?: (u: string) => Promise<void> | void } } | undefined;
    if (electron?.shell?.openExternal) {
      void electron.shell.openExternal(url);
      return;
    }
  } catch {
    /* 移动端 / 拿不到 electron：走下面的兜底 */
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

