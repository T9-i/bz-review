/**
 * 复习面板的 Obsidian 原生标签页（reviewPanelMode = native）
 *
 * 只做三件事：把面板壳挂进 contentEl、把「关闭」接到标签页自己身上、关窗时收场。
 * 面板 DOM 与事件全在 UIManager（ui.ts），这里不重复任何业务逻辑——所以两种
 * 打开方式的行为天然一致，不会出现「原生页里少了个按钮」这类分叉。
 */
import { ItemView, type WorkspaceLeaf } from 'obsidian';
import { ensureReview, uiManager } from './index';
import { reviewApp } from './app';
import { t } from '../i18n';
import { markOwned, SCOPE_ATTR } from '../core/scope';
import { REVIEW_VIEW_TYPE } from './panel-mode';

export class ReviewPanelView extends ItemView {
  /** 打过作用域锚点的 leaf 容器：关闭时摘掉，免得这个标签页以后开别的视图也被藏标题栏 */
  private leafOwned: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  getViewType(): string {
    return REVIEW_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t('view.review');
  }

  getIcon(): string {
    return 'calendar-check';
  }

  async onOpen(): Promise<void> {
    // 命令/ribbon 进来时已 ensure 过；直接开标签页（工作区恢复）时也要自己兜一次
    ensureReview(this.app);
    markOwned(this.contentEl);
    this.contentEl.addClass('bzrv-panel-host');
    /* 2026-12-02：像 bz-bill 一样藏掉宿主自带的标题栏（.view-header），
       插件的页签行就是这一页唯一的头。锚点打在 leaf 容器上，样式才作用域得住；
       onClose 要摘掉——这个 leaf 之后可能被用户拿去开别的视图。 */
    const leafContent = this.containerEl.closest<HTMLElement>('.workspace-leaf-content');
    if (leafContent) {
      markOwned(leafContent);
      this.leafOwned = leafContent;
    }
    uiManager?.mountInto(this.contentEl);
    /* 面板自己的右上角就有筛选/多选/设置三颗按钮，常驻逾期通知会正压在上面
       （通知 z 更高，点击落在通知上）——进面板先把它收掉。 */
    reviewApp.hideOverdueNotice();
    /* 原生页里的 ✕ 与 ESC 都走 hideMain → 这里：关掉标签页本身。
       样式撑满由 styles.css 的 .bzrv-panel-in-view 接管。 */
    if (uiManager) {
      uiManager.onRequestClose = () => {
        void this.leaf.detach();
      };
    }
    await uiManager?.showMain();
  }

  async onClose(): Promise<void> {
    uiManager?.releaseView();
    this.contentEl.removeClass('bzrv-panel-host');
    if (this.leafOwned) {
      this.leafOwned.removeAttribute(SCOPE_ATTR);
      this.leafOwned = null;
    }
  }
}
