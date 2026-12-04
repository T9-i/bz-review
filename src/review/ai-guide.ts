/* ============================================================
 * 复习 · AI 未配置的引导（review/ai-guide.ts）
 *
 * 2026-11-19 用户口径：AI 功能在「自己没配 + 共享也没借到」时要给一个能点的
 * 出口——点了直接落到设置面板的 AI 组，而不是一句「看看 AI 配置」让人自己找。
 *
 * 判据只认 `getAIProvider()`：它内部已经处理了「共享 bz Reader 的配置」，
 * 换句话说共享开着且对方配好了，这里就不会弹。
 * ============================================================ */
import { openFlowDialog } from '../core/flow-dialog';
import { requestSettingsPanel } from '../core/settings-provider';
import { t } from '../i18n/strings';

/** 把错误压成人话（缺密钥的原始错误已经够清楚，别再套一层） */
function errText(e: unknown): string {
  const msg = (e as Error)?.message;
  return typeof msg === 'string' ? msg.trim() : '';
}

/**
 * 探测 AI 是否就绪（只探测，不弹引导框）。
 *
 * 判据只认 `getAIProvider()`（它内部已处理「共享 bz Reader 的配置」）。
 * 这是域内唯一的探测实现：aiReadyOrGuide() 与 isAiReady() 都走这里，
 * 不再让做题面板之类的调用方各写一份 getAIProvider 的 try/catch。
 */
export async function probeAi(): Promise<{ ok: boolean; detail: string }> {
  const { getAIProvider } = await import('../core/ai');
  try {
    await getAIProvider();
    return { ok: true, detail: '' };
  } catch (e) {
    return { ok: false, detail: errText(e) };
  }
}

/** 只判断 AI 是否就绪，不弹引导（题库 meta 之类「配没配」展示用）；需要引导出口时用 aiReadyOrGuide */
export async function isAiReady(): Promise<boolean> {
  return (await probeAi()).ok;
}

/**
 * AI 就绪检查；没就绪 → 弹引导框并返回 false。
 *
 * @param why 这一步为什么需要 AI（「重新生成要用 AI」这种），拼进提示正文。
 * @param opts.beforeOpen 用户点「去设置 AI」时先执行——调用方用来关掉自己那层
 *   弹窗。不关的话设置页会被压在弹窗下面，用户看到的就是「点了没反应」
 *   （2026-12-04 桌面端 / 移动端都踩到过）。
 */
export async function aiReadyOrGuide(
  why?: string,
  opts: { beforeOpen?: () => void } = {},
): Promise<boolean> {
  const probe = await probeAi();
  if (probe.ok) return true;
  const detail = probe.detail || t('aig.notConfigured');
  void openFlowDialog({
    title: t('aig.notConfiguredShort'),
    message:
      `${why ? `${why}，` : ''}${detail}。` +
      t('aig.howto') +
      t('aig.shareHint'),
    actions: [
      { label: t('aig.goSettings'), value: 'settings', cta: true },
      { label: t('aig.later'), value: 'cancel' },
    ],
  }).then((v) => {
    if (v !== 'settings') return;
    /* 先让调用方收起挡在设置页前面的弹窗，再跳设置 */
    try {
      opts.beforeOpen?.();
    } catch {
      /* 关闭失败不挡跳转 */
    }
    /* 设置是本插件主面板里的内置页；anchor='ai' 让页面滚到 AI 组 */
    requestSettingsPanel('review', 'ai');
  });
  return false;
}
