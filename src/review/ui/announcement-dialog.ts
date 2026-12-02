/* ============================================================
 * bz Review · 公告弹窗（src/review/ui/announcement-dialog.ts）
 *
 * 与更新日志同一份在线数据（bzr-data 的 `announcement` 字段）。
 * 一条公告按 id 只弹一次，过截止日不弹；内容块支持文字 / 图片 /
 * 带链接的文字 / 视频。远端不可信：解析层已卡协议与长度，这里只画。
 * ============================================================ */
import { uiModal } from '../../core/ui/modal';
import { openExternalUrl } from './links-bridge';
import { t, locale } from '../../i18n';
import type { BzrAnnouncement, BzrAnnouncementBlock, BzrL10n } from './bzr-data';

const PLAY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6.5v11l9-5.5-9-5.5z" fill="currentColor"/></svg>';
const DIRECT_VIDEO_RE = /\.(mp4|webm|ogv|ogg|mov)(\?.*)?$/i;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  );
}

function pick(text: BzrL10n): string {
  return locale() === 'zh' ? text.zh : text.en;
}

function blockHtml(block: BzrAnnouncementBlock): string {
  if (block.type === 'text') {
    return `<p class="bzrv-ann-p">${esc(pick(block.text))}</p>`;
  }
  if (block.type === 'image') {
    return `<figure class="bzrv-ann-fig"><img src="${esc(block.src)}" alt="${esc(t('announce.image'))}" loading="lazy" referrerpolicy="no-referrer"></figure>`;
  }
  if (block.type === 'link') {
    return `<button class="bzrv-ann-link" type="button" data-role="anopen" data-href="${esc(block.href)}">` +
      `<span class="bzrv-ann-link-text">${esc(pick(block.text))}</span>` +
      '<span class="bzrv-ann-link-arrow">↗</span></button>';
  }
  if (DIRECT_VIDEO_RE.test(block.href)) {
    return `<video class="bzrv-ann-video" src="${esc(block.href)}" controls preload="metadata"></video>`;
  }
  return `<button class="bzrv-ann-video-card" type="button" data-role="anopen" data-href="${esc(block.href)}">` +
    `<span class="bzrv-ann-play">${PLAY_SVG}</span>` +
    `<span class="bzrv-ann-video-text">${esc(t('announce.video'))}</span></button>`;
}

/** 打开公告；调用方负责「是否已看过 / 是否过期」的判断 */
export function openAnnouncementDialog(a: BzrAnnouncement): void {
  const blocks = a.blocks.map(blockHtml).join('');
  const title = a.title ? pick(a.title) : t('announce.title');
  const summary = a.summary ? `<p class="bzrv-ann-summary">${esc(pick(a.summary))}</p>` : '';
  const modal = uiModal({
    title,
    head: false,
    className: 'bzrv-ann-dialog',
    content:
      '<div class="bzrv-ann">' +
      '<div class="bzrv-ann-head">' +
      '<div class="bzrv-ann-brand"><span class="bzrv-ann-seal">BZ</span>' +
      `<span class="bzrv-ann-kicker">BZ REVIEW · ${esc(t('announce.title'))}</span></div>` +
      `<button class="bzrv-ann-x" type="button" data-role="anclose"><span class="bzrv-sr-only">${esc(t('announce.close'))}</span>×</button>` +
      '</div>' +
      '<div class="bzrv-ann-scroll">' +
      `<h1 class="bzrv-ann-title">${esc(title)}</h1>${summary}` +
      `<div class="bzrv-ann-body">${blocks}</div>` +
      '</div>' +
      `<div class="bzrv-ann-foot">` +
      `<button class="bzrv-btn bzrv-btn--primary" type="button" data-role="anclose">${esc(t('announce.close'))}</button></div>` +
      '</div>',
  });
  modal.mask.classList.add('bzrv-ann-mask');
  modal.popup.querySelectorAll<HTMLImageElement>('.bzrv-ann-fig img').forEach((img) => {
    img.addEventListener('error', () => img.closest('.bzrv-ann-fig')?.remove());
  });
  modal.popup.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target?.closest) return;
    if (target.closest('[data-role="anclose"]')) {
      modal.close();
      return;
    }
    const open = target.closest<HTMLElement>('[data-role="anopen"]');
    if (open) {
      const href = open.dataset.href || '';
      if (href) openExternalUrl(href);
    }
  });
}
