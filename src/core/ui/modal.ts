/* ============================================================
 * bz 组件库 · 居中模态（src/core/ui/modal.ts）
 * 几何 / 关闭路径 / 焦点已收口到 core/ui/sheet.ts 的共用抽屉壳：
 *   桌面居中弹窗，≤768px 自动变贴底抽屉（限高 / 抓手 / 安全区 / 键盘避让）。
 * 本文件只保留 uiModal 的对外契约与表单提交基元。
 * ESC 经 escManager 单例注册（先开先关，后开优先）。
 * 焦点管理（R13 / 效率整改 2）：打开聚焦首个可交互元素（autofocus: false
 *   逃生口）、Tab 圈闭在弹窗内、关闭还原焦点到触发元素——均由共用壳执行。
 * ============================================================ */
import { setMarkup } from './markup';
import { openSheet } from './sheet';
/**
 * bindFormSubmit（效率基元，diary 写链路效率#2 首个消费方）：弹窗表单回车提交。
 * - Ctrl/⌘+Enter：恒提交（textarea / 按钮聚焦 / 无聚焦都在内）；
 * - 纯 Enter：仅在单行 input（HTMLInputElement）聚焦时提交；textarea 不拦（回车换行）；
 *   域内已消费（preventDefault）的放行不重复提交——keydown 消费时浏览器不再派发
 *   keypress、keypress 消费时冒泡到本层可见 defaultPrevented，uiSuggest 接管回填与
 *   diary 手输日期 commitManualEdit 两条路径都不双发；uiSuggest 开着但无高亮项时
 *   放行提交（suggest.ts 效率整改 12 口径一致）；
 * - 标 data-bz-no-form-submit 的 input 豁免（弹窗内过滤/搜索框：回车只筛不提交）。
 * 纯 Enter 走 keypress 段监听：输入框的 keypress 消费在 target 阶段先于本层冒泡，
 * defaultPrevented 可见；Ctrl/⌘+Enter 走 keydown 段（Chrome 不为组合键派发 keypress）。
 */
export function bindFormSubmit(popup: HTMLElement, onSubmit: () => void): void {
  popup.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key !== 'Enter') return;
    if (!(e.ctrlKey || e.metaKey)) return; // 纯 Enter 交 keypress 段（输入框消费在彼处可见）
    e.preventDefault();
    onSubmit();
  });
  popup.addEventListener('keypress', (e: KeyboardEvent) => {
    if (e.defaultPrevented) return; // uiSuggest 接管 / 域内输入框已消费（如手输日期提交）
    if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return; // Ctrl/⌘+Enter 已在 keydown 段提交
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return; // 仅单行 input；textarea 回车换行不拦
    if (t.dataset.bzNoFormSubmit !== undefined) return; // 过滤/搜索框豁免
    e.preventDefault();
    onSubmit();
  });
}

/**
 * 存活 uiModal 登记表（M13/A1）：open 登记 close 句柄、close 注销（幂等 close 防双注销）。
 * 插件卸载时 closeAllModals() 统一收口（main.ts onunload 清单）——否则禁用插件后遮罩残留
 * 且 ESC 已被 escManager.destroy 短路，只剩点遮罩可关。卸载语义直接 close（绕过 requestClose）：
 * 脏表单确认框在「插件正在消失」的前提下没有意义。遍历副本：close 会同步改集合。
 */
const liveModals = new Set<() => void>();

/** 关闭全部存活 uiModal（unload 收口；未打开时 no-op，可无条件调用） */
export function closeAllModals(): void {
  for (const close of [...liveModals]) close();
}

export interface BzModalOpts {
  content: HTMLElement | string;   // 弹窗内容（元素或 HTML 片段）
  maxWidth?: number;               // 桌面宽度上限 px（不传 = 内容自适应，仍受视口 -32px 约束）；与 size 二选一，size 优先
  size?: 'sm' | 'md' | 'lg' | 'full'; // 宽度档 token（components.css 的 .bzrv-modal--*），统一 8 个弹窗体量
  head?: boolean;                  // 带标题头行——默认 false；头行含标题 + 统一 ✕（原 issue 271「无关闭钮」已按上架一致性收口）
  title?: string;
  onClose?: () => void;            // 关闭回调（遮罩/ESC）
  /** 关闭意图拦截（issue 365 第 5 项，脏表单弹窗用）：提供时遮罩点击/ESC 改调 requestClose——
   *  由消费方决定放行（自行调 close()）还是先弹放弃确认；不直接关。缺省 = 直接关。 */
  requestClose?: () => void;
  className?: string;              // 附加到 popup 的类
  /** 初始焦点管理开关（效率整改 2）：缺省 true = 打开聚焦首个可交互元素 + 关闭还原焦点；
   *  传 false 逃生口——特殊弹窗（如需聚焦特定控件的域自管焦点）完全跳过本组件的焦点接管 */
  autofocus?: boolean;
  /** 关闭方式开关（首次引导用）：缺省 true = 点遮罩 / ESC 都能关；
   *  false = 只能由代码显式 close()，遮罩点击与 ESC 都不理会。
   *  适用场景只有一个——**必须走完的流程**（引导没走完就被关掉等于静默中断，
   *  用户看到的是「插件打不开」）。普通弹窗别用。 */
  closable?: boolean;
}

/** 打开居中模态，返回 { mask, popup, close } */
export function uiModal(opts: BzModalOpts): { mask: HTMLElement; popup: HTMLElement; close: () => void } {
  const focusEnabled = opts.autofocus !== false;
  // 存活登记表要拿 close 句柄；先赋 noop，等壳建好后再换真句柄（onClose 只在关闭时触发，不会早于赋值）
  let closeRef: () => void = () => {};

  const sheet = openSheet({
    // 宽度统一走 size 修饰类；maxWidth 仅给未迁移到 size 的调用方兜底（同传时 size 优先）
    className: (opts.size ? `bzrv-modal--${opts.size}` : '') + (opts.className ? ` ${opts.className}` : ''),
    maxWidth: opts.size ? undefined : opts.maxWidth,
    // 读屏语义（对齐 flow-dialog 契约）：弹窗容器为模态 dialog，标题随 head 透出
    srTitle: opts.title,
    headClass: opts.head ? 'bzrv-dialog-head' : undefined,
    // 关闭意图统一走 attemptClose：有 requestClose 时交消费方拦截（脏表单先确认），否则直接关
    requestClose: opts.requestClose,
    closable: opts.closable !== false,
    escLayer: 'bzrv-modal',
    autofocus: focusEnabled,
    focusTrap: focusEnabled,
    // 首页返回总线（从首页菜单点开的表单弹窗，关掉即「功能闭合」；主面板内的弹窗不受影响）
    notifyFloatClosed: true,
    onClose: () => {
      liveModals.delete(closeRef); // 存活登记表注销（幂等 close 只走一次）
      opts.onClose?.();
    },
    build: (h) => {
      if (opts.head) {
        const head = h.head;
        if (head) {
          const title = createSpan();
          title.className = 'bzrv-dialog-title';
          title.textContent = opts.title || '';
          head.appendChild(title);
          // 统一关闭钮：sr-only 名字（禁 title/aria-label 悬停气泡），点击走 requestClose（含脏表单拦截）
          const closeX = createEl('button', { cls: 'bzrv-dialog-x' });
          closeX.type = 'button';
          closeX.appendChild(Object.assign(createSpan(), { className: 'bzrv-sr-only', textContent: '关闭' }));
          closeX.createSpan({ text: '✕' });
          closeX.addEventListener('click', () => h.requestClose());
          head.appendChild(closeX);
        }
      }
      if (typeof opts.content === 'string') setMarkup(h.body, opts.content);
      else h.body.appendChild(opts.content);
    },
  });

  closeRef = sheet.close;
  liveModals.add(closeRef); // 存活登记（closeAllModals 卸载收口用）
  return { mask: sheet.mask, popup: sheet.popup, close: sheet.close };
}
