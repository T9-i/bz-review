/**
 * 自动加载更多（2026-12-02）
 *
 * 长列表只先渲染一小批；底部哨兵进入视口时再追加下一批，不整页重绘。
 * 一万张卡也不会在打开页面时一次性变成 DOM。
 */
export interface AutoListOptions<T> {
  /** 条目容器，只往里追加，不重建 */
  host: HTMLElement;
  /** 哨兵，放在 host 之后；进视口就追加下一批 */
  sentinel: HTMLElement;
  items: readonly T[];
  /** 已经渲染过的条数 */
  start: number;
  batch?: number;
  root?: HTMLElement | null;
  /** 追加 [start, start+batch) 这一段；只追加，不要清空 host */
  render: (items: readonly T[], start: number) => void;
  onProgress?: (shown: number, total: number) => void;
  loadingText?: string;
  doneText?: string;
}

const DEFAULT_BATCH = 60;

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  let node = el.parentElement;
  while (node) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(style.overflowY)) return node;
    node = node.parentElement;
  }
  return null;
}

export class AutoList<T> {
  private readonly opts: AutoListOptions<T>;
  private readonly batch: number;
  private readonly root: HTMLElement | null;
  private observer: IntersectionObserver | null = null;
  private shown: number;
  private destroyed = false;
  private loading = false;
  private raf: number | null = null;

  constructor(opts: AutoListOptions<T>) {
    this.opts = opts;
    this.batch = Math.max(1, Math.floor(opts.batch ?? DEFAULT_BATCH));
    this.shown = Math.min(Math.max(0, opts.start), opts.items.length);
    this.root = opts.root === undefined ? scrollParentOf(opts.host) : opts.root;
    this.opts.sentinel.classList.add('bzrv-auto-sentinel');
    this.opts.sentinel.setAttribute('aria-hidden', 'true');
    if (this.shown >= opts.items.length) {
      this.finish();
      return;
    }
    this.attach();
    this.paintLabel(opts.loadingText ?? '');
    this.checkSoon();
  }

  /** 当前已渲染到第几条（含首屏） */
  get count(): number {
    return this.shown;
  }

  /** 主动加载一批；滚动到哨兵时也会自动调用 */
  loadMore(): void {
    if (this.destroyed || this.loading) return;
    if (this.shown >= this.opts.items.length) {
      this.finish();
      return;
    }
    this.loading = true;
    const end = Math.min(this.shown + this.batch, this.opts.items.length);
    try {
      this.opts.render(this.opts.items.slice(this.shown, end), this.shown);
      this.shown = end;
      this.opts.onProgress?.(this.shown, this.opts.items.length);
    } catch (err) {
      console.error('[bzrv] auto list render failed', err);
      this.loading = false;
      this.finish();
      return;
    }
    this.loading = false;
    if (this.shown >= this.opts.items.length) this.finish();
    else this.checkSoon();
  }

  /** 数据变了就换一份；页面重绘时直接新建，旧实例先 destroy */
  reset(items: readonly T[], start = 0): void {
    if (this.destroyed) return;
    (this.opts as { items: readonly T[] }).items = items;
    this.shown = Math.min(Math.max(0, start), items.length);
    this.opts.sentinel.classList.remove('is-done');
    this.opts.sentinel.style.removeProperty('display');
    this.paintLabel(this.opts.loadingText ?? '');
    if (this.shown >= items.length) {
      this.finish();
      return;
    }
    this.attach();
    this.checkSoon();
  }

  destroy(): void {
    this.destroyed = true;
    this.disconnect();
    if (this.raf !== null) {
      window.cancelAnimationFrame(this.raf);
      this.raf = null;
    }
  }

  private attach(): void {
    if (this.observer || typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) this.loadMore();
      },
      { root: this.root, rootMargin: '240px 0px' },
    );
    this.observer.observe(this.opts.sentinel);
  }

  private disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  private checkSoon(): void {
    if (this.destroyed || this.raf !== null) return;
    this.raf = window.requestAnimationFrame(() => {
      this.raf = null;
      if (this.destroyed) return;
      if (this.shown >= this.opts.items.length) {
        this.finish();
        return;
      }
      const rect = this.opts.sentinel.getBoundingClientRect();
      /* 容器隐藏（非活动页签、关掉的侧栏、display:none 的弹窗）时 rect 全是 0，
         不能当成「已在视口内」，否则会在看不见的地方把整份列表追加完。 */
      if (!rect.width && !rect.height && !rect.top && !rect.bottom) return;
      const rootRect = this.root
        ? this.root.getBoundingClientRect()
        : { top: 0, bottom: window.innerHeight || 0 };
      if (rect.top <= rootRect.bottom + 240) this.loadMore();
    });
  }

  private finish(): void {
    this.disconnect();
    this.opts.sentinel.classList.add('is-done');
    this.opts.sentinel.textContent = this.opts.doneText ?? '';
    this.opts.onProgress?.(this.shown, this.opts.items.length);
  }

  private paintLabel(text: string): void {
    this.opts.sentinel.textContent = text;
  }
}
