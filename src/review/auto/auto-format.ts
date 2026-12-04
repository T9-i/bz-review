/* 自动加入 · 纯文案与分组（不碰 obsidian，设置页与测试共用） */
import { t } from '../../i18n/strings';
import {
  autoCounter,
  folderBaseName,
  monthAddedOf,
  type AutoConfig,
  type AutoExclusion,
  type AutoFolder,
  type AutoFolderPolicy,
  type AutoPolicy,
} from './auto-config';

export function policyLabel(p: AutoFolderPolicy): string {
  switch (p) {
    case 'auto':
      return t('settings.auto.policy.auto');
    case 'notify':
      return t('settings.auto.policy.notify');
    case 'inherit':
      return t('settings.auto.policy.inherit');
    default:
      return t('settings.auto.policy.ask');
  }
}

export function policyHint(p: AutoPolicy): string {
  switch (p) {
    case 'auto':
      return t('settings.auto.policy.autoHint');
    case 'notify':
      return t('settings.auto.policy.notifyHint');
    default:
      return t('settings.auto.policy.askHint');
  }
}

/** 组头摘要：「2 个文件夹 · 先问我」；一个都没有时说「还没设置」 */
export function autoSummaryText(cfg: AutoConfig): string {
  const { total, paused } = autoCounter(cfg);
  if (total === 0) return t('settings.auto.sum.none');
  const parts = [t('settings.auto.sum.folders', { n: total })];
  if (paused > 0) parts.push(t('settings.auto.sum.paused', { n: paused }));
  parts.push(policyLabel(cfg.policy));
  return parts.join(' · ');
}

/** 目录行副标题：路径 · 已加入 N 篇 · 本月 +N（路径与标题重复、计数为 0 时省略） */
export function folderSubtitle(folder: AutoFolder, addedCount: number, now = Date.now()): string {
  const parts: string[] = folder.path.includes('/') ? [folder.path] : [];
  if (addedCount > 0) parts.push(t('settings.auto.total', { n: addedCount }));
  const month = monthAddedOf(folder, now);
  if (month > 0) parts.push(t('settings.auto.month', { n: month }));
  return parts.join(' · ');
}

export function exclusionReasonLabel(reason: AutoExclusion['reason']): string {
  return reason === 'manual' ? t('settings.auto.exReasonManual') : t('settings.auto.exReasonDelete');
}

export interface ExclusionGroup {
  key: string;
  title: string;
  /** 目录路径（未归类为空） */
  path: string;
  items: AutoExclusion[];
  orphan: boolean;
}

/** 例外按目录分组；找不到归属的收进「未归类」 */
export function exclusionGroups(cfg: AutoConfig): ExclusionGroup[] {
  const groups: ExclusionGroup[] = [];
  const byId = new Map(cfg.folders.map((f) => [f.id, f]));
  const buckets = new Map<string, AutoExclusion[]>();
  const orphans: AutoExclusion[] = [];
  for (const ex of cfg.excluded) {
    const owner = ex.folderId ? byId.get(ex.folderId) : undefined;
    if (!owner) {
      orphans.push(ex);
      continue;
    }
    const list = buckets.get(owner.id) ?? [];
    list.push(ex);
    buckets.set(owner.id, list);
  }
  for (const folder of cfg.folders) {
    const items = buckets.get(folder.id);
    if (!items?.length) continue;
    groups.push({
      key: folder.id,
      title: folderBaseName(folder.path) || folder.path,
      path: folder.path,
      items: items.sort((a, b) => a.path.localeCompare(b.path)),
      orphan: false,
    });
  }
  if (orphans.length) {
    groups.push({
      key: 'orphan',
      title: t('settings.auto.exOrphan'),
      path: '',
      items: orphans.sort((a, b) => a.path.localeCompare(b.path)),
      orphan: true,
    });
  }
  return groups;
}

/** 例外条数（组头用） */
export function exclusionCount(cfg: AutoConfig): number {
  return cfg.excluded.length;
}
