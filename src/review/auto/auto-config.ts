/* ============================================================
 * 自动加入 · 配置与判断（2026-12-04 重做）
 *
 * 这一层只做三件事，全部是纯函数，不碰 Obsidian、不碰 DOM：
 *  1. 把「设置里那堆 JSON」读成一个能放心用的结构（旧数据在这里迁移）；
 *  2. 回答「某条路径归哪个文件夹管、是不是例外、该用哪种处理方式」；
 *  3. 提供增删改的纯函数，写盘由 auto-actions 统一提交。
 *
 * 为什么不再用「一个字符串数组 + 一个全局排除数组」：
 *  - 目录改名后字符串对不上，监控静默失效；
 *  - 排除记录靠路径前缀认领归属，目录一改名就成孤儿；
 *  - 移除目录时只能靠前缀一把清空，用户不知道清掉了什么。
 * 现在目录有稳定 id，例外记录挂 id，改名只动 path。
 * ========================================================== */
import { isUnderFolder } from '../../core/utils';

/** 新笔记的三种处理方式 */
export const AUTO_POLICIES = ['auto', 'ask', 'notify'] as const;
export type AutoPolicy = (typeof AUTO_POLICIES)[number];
/** 单个目录可以「跟随全局」，也可以自己定 */
export type AutoFolderPolicy = AutoPolicy | 'inherit';

export const DEFAULT_AUTO_POLICY: AutoPolicy = 'ask';

/** 一个被监控的文件夹（id 在改名/移动后保持不变） */
export interface AutoFolder {
  id: string;
  /** 当前 vault 相对路径（'' 不允许出现） */
  path: string;
  addedAt: number;
  /** 覆盖全局策略；inherit = 跟随全局 */
  policy: AutoFolderPolicy;
  /** 暂停：还留着配置，但不再处理任何事件 */
  paused?: boolean;
  /** 累计自动加入成功篇数（只统计真正入库的） */
  addedTotal?: number;
  /** 统计月份（YYYY-MM）与当月篇数；跨月读取时按 0 算 */
  monthKey?: string;
  monthAdded?: number;
}

/** 一条「不要自动加入」的记录 */
export interface AutoExclusion {
  path: string;
  /** 归属目录；null = 找不到归属（迁移遗留 / 目录已移除），在「未归类」里管理 */
  folderId: string | null;
  reason: 'delete' | 'manual';
  at: number;
}

export interface AutoConfig {
  policy: AutoPolicy;
  folders: AutoFolder[];
  excluded: AutoExclusion[];
}

/** 读设置时只要求这几个字段，测试可以传最小对象 */
export interface AutoConfigSource {
  /** 结构版本：2 = 目录对象 + 例外挂目录；缺失/0/1 = 旧两数组，启动时迁移 */
  reviewAutoVersion?: unknown;
  reviewAutoFolders?: unknown;
  reviewAutoPolicy?: unknown;
  reviewAutoExcluded?: unknown;
  /** 旧字段：只在没有新字段时作为迁移来源 */
  reviewWatchedFolders?: unknown;
  reviewExcludedNotes?: unknown;
}

/** 当前设置结构版本；只有 ≥ 这个数才认新字段，避免默认值把旧数据盖掉 */
export const AUTO_CONFIG_VERSION = 2;

const isPolicy = (v: unknown): v is AutoPolicy => typeof v === 'string' && (AUTO_POLICIES as readonly string[]).includes(v);
const isFolderPolicy = (v: unknown): v is AutoFolderPolicy => v === 'inherit' || isPolicy(v);

/** vault 相对路径归一：去首尾空白与斜杠、反斜杠换正斜杠；根目录返回 '' */
export function normalizeFolderPath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

/** 显示用短名：取最后一段；根目录给整条路径 */
export function folderBaseName(path: string): string {
  const p = normalizeFolderPath(path);
  if (!p) return '';
  const i = p.lastIndexOf('/');
  return i === -1 ? p : p.slice(i + 1);
}

/** 当前月份键（本地时区；统计只关心「这个月」） */
export function monthKeyOf(now: number): string {
  const d = new Date(now);
  const m = d.getMonth() + 1;
  return `${d.getFullYear()}-${m < 10 ? '0' : ''}${m}`;
}

/** 某目录本月自动加入篇数：跨月一律 0（不回头改旧记录） */
export function monthAddedOf(folder: AutoFolder, now = Date.now()): number {
  if (folder.monthKey !== monthKeyOf(now)) return 0;
  const n = Number(folder.monthAdded);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 从原始设置读出结构；新字段缺失时按旧字段迁移（不写盘，写盘在 loadSettings） */
export function readAutoConfig(source: AutoConfigSource | null | undefined): AutoConfig {
  const s = source ?? {};
  /* 版本门：loadSettings 用 Object.assign 合并 DEFAULT_SETTINGS，旧用户也会凭空多出
     reviewAutoFolders: []。只看「数组存在」会把旧目录全丢掉，所以必须认版本号。 */
  const upgraded = Number(s.reviewAutoVersion) >= AUTO_CONFIG_VERSION;
  if (upgraded && Array.isArray(s.reviewAutoFolders)) {
    return normalizeAutoConfig({
      policy: isPolicy(s.reviewAutoPolicy) ? s.reviewAutoPolicy : DEFAULT_AUTO_POLICY,
      folders: s.reviewAutoFolders as AutoFolder[],
      excluded: Array.isArray(s.reviewAutoExcluded) ? (s.reviewAutoExcluded as AutoExclusion[]) : [],
    });
  }
  /* 旧数据迁移：目录数组 + 全局排除数组按归属拆开，拆不进的留 folderId=null */
  const legacyFolders = Array.isArray(s.reviewWatchedFolders) ? (s.reviewWatchedFolders as unknown[]) : [];
  const legacyExcluded = Array.isArray(s.reviewExcludedNotes) ? (s.reviewExcludedNotes as unknown[]) : [];
  const folders: AutoFolder[] = [];
  for (const raw of legacyFolders) {
    const path = normalizeFolderPath(raw);
    if (!path) continue;
    folders.push({ id: `auto-${folders.length + 1}`, path, addedAt: 0, policy: 'inherit' });
  }
  const cfg: AutoConfig = { policy: DEFAULT_AUTO_POLICY, folders, excluded: [] };
  for (const raw of legacyExcluded) {
    const path = typeof raw === 'string' ? raw.trim() : '';
    if (!path) continue;
    const owner = folderOfPath(cfg, path);
    cfg.excluded.push({ path, folderId: owner?.id ?? null, reason: 'delete', at: 0 });
  }
  return normalizeAutoConfig(cfg);
}

/**
 * 归一：去重、排序、修脏值、把例外记录重新挂到最深的目录上。
 *
 * 注意「最深」：父目录和子目录都被监控时，子目录赢——用户显式加过子目录，
 * 就该按子目录的策略走。例外记录同理。
 */
export function normalizeAutoConfig(cfg: AutoConfig): AutoConfig {
  const folders: AutoFolder[] = [];
  const seenPaths = new Set<string>();
  const seenIds = new Set<string>();
  let seq = 0;
  for (const raw of cfg.folders ?? []) {
    const path = normalizeFolderPath(raw?.path);
    if (!path || seenPaths.has(path)) continue;
    seq++;
    let id = String(raw?.id ?? '').trim();
    if (!id || seenIds.has(id)) {
      do {
        id = `auto-${seq}`;
        seq++;
      } while (seenIds.has(id));
    }
    seenPaths.add(path);
    seenIds.add(id);
    const addedAt = Number(raw?.addedAt);
    const monthAdded = Number(raw?.monthAdded);
    const addedTotal = Number(raw?.addedTotal);
    folders.push({
      id,
      path,
      addedAt: Number.isFinite(addedAt) && addedAt > 0 ? addedAt : 0,
      policy: isFolderPolicy(raw?.policy) ? raw.policy : 'inherit',
      ...(raw?.paused === true ? { paused: true } : {}),
      ...(Number.isFinite(addedTotal) && addedTotal > 0 ? { addedTotal } : {}),
      ...(typeof raw?.monthKey === 'string' && raw.monthKey ? { monthKey: raw.monthKey } : {}),
      ...(Number.isFinite(monthAdded) && monthAdded > 0 ? { monthAdded } : {}),
    });
  }
  folders.sort((a, b) => a.path.localeCompare(b.path));
  const next: AutoConfig = {
    policy: isPolicy(cfg.policy) ? cfg.policy : DEFAULT_AUTO_POLICY,
    folders,
    excluded: [],
  };
  const seenEx = new Set<string>();
  for (const raw of cfg.excluded ?? []) {
    const path = String(raw?.path ?? '').trim();
    if (!path || seenEx.has(path)) continue;
    seenEx.add(path);
    const owner = folderOfPath(next, path);
    const folderId = owner?.id ?? null;
    const at = Number(raw?.at);
    next.excluded.push({
      path,
      folderId,
      reason: raw?.reason === 'manual' ? 'manual' : 'delete',
      at: Number.isFinite(at) && at > 0 ? at : 0,
    });
  }
  next.excluded.sort((a, b) => a.path.localeCompare(b.path));
  return next;
}

/** 路径归属：最深前缀匹配；根目录不参战 */
export function folderOfPath(cfg: AutoConfig, path: string): AutoFolder | null {
  const p = String(path ?? '').trim();
  if (!p) return null;
  let hit: AutoFolder | null = null;
  for (const f of cfg.folders) {
    if (!isUnderFolder(f.path, p)) continue;
    if (!hit || f.path.length > hit.path.length) hit = f;
  }
  return hit;
}

/** 这个目录实际生效的策略（跟随全局时读全局） */
export function effectivePolicy(cfg: AutoConfig, folder: AutoFolder): AutoPolicy {
  return folder.policy === 'inherit' ? cfg.policy : folder.policy;
}

/** 是否被排除（只看路径，不看归属） */
export function isExcluded(cfg: AutoConfig, path: string): boolean {
  return cfg.excluded.some((e) => e.path === path);
}

/** 组头摘要要的三个数 */
export function autoCounter(cfg: AutoConfig): { total: number; paused: number } {
  let paused = 0;
  for (const f of cfg.folders) if (f.paused) paused++;
  return { total: cfg.folders.length, paused };
}

/** 加目录：已存在则原样返回（added=false） */
export function addFolderToConfig(
  cfg: AutoConfig,
  path: string,
  now = Date.now(),
  idFactory?: (n: number) => string,
): { config: AutoConfig; folder: AutoFolder | null; added: boolean } {
  const p = normalizeFolderPath(path);
  if (!p) return { config: cfg, folder: null, added: false };
  const existed = cfg.folders.find((f) => f.path === p);
  if (existed) return { config: cfg, folder: existed, added: false };
  let n = cfg.folders.length + 1;
  let id = idFactory ? idFactory(n) : `auto-${n}`;
  const taken = new Set(cfg.folders.map((f) => f.id));
  while (taken.has(id)) {
    n++;
    id = idFactory ? idFactory(n) : `auto-${n}`;
  }
  const folder: AutoFolder = { id, path: p, addedAt: now, policy: 'inherit' };
  return {
    config: normalizeAutoConfig({ ...cfg, folders: [...cfg.folders, folder] }),
    folder,
    added: true,
  };
}

/** 移除目录：它的例外记录一起走；返回被清掉的例外条数 */
export function removeFolderFromConfig(
  cfg: AutoConfig,
  folderId: string,
): { config: AutoConfig; cleared: number } {
  const before = cfg.excluded.length;
  const folders = cfg.folders.filter((f) => f.id !== folderId);
  const excluded = cfg.excluded.filter((e) => e.folderId !== folderId);
  return {
    config: normalizeAutoConfig({ ...cfg, folders, excluded }),
    cleared: before - excluded.length,
  };
}

export function setFolderPolicyInConfig(cfg: AutoConfig, folderId: string, policy: AutoFolderPolicy): AutoConfig {
  return normalizeAutoConfig({
    ...cfg,
    folders: cfg.folders.map((f) => (f.id === folderId ? { ...f, policy } : f)),
  });
}

export function setFolderPausedInConfig(cfg: AutoConfig, folderId: string, paused: boolean): AutoConfig {
  return normalizeAutoConfig({
    ...cfg,
    folders: cfg.folders.map((f) => {
      if (f.id !== folderId) return f;
      const next: AutoFolder = { ...f };
      if (paused) next.paused = true;
      else delete next.paused;
      return next;
    }),
  });
}

/**
 * 文件夹整体改名 / 移动：目录路径、其下例外记录路径一起改道。
 * 例外归属重新按「最深目录」算一遍；改了以后还能落在某目录下就保留。
 */
export function renameFolderInConfig(cfg: AutoConfig, oldPath: string, newPath: string): AutoConfig {
  const from = normalizeFolderPath(oldPath);
  const to = normalizeFolderPath(newPath);
  if (!from || !to || from === to) return cfg;
  const remap = (p: string): string => (isUnderFolder(from, p) ? to + p.slice(from.length) : p);
  return normalizeAutoConfig({
    ...cfg,
    folders: cfg.folders.map((f) => (isUnderFolder(from, f.path) ? { ...f, path: remap(f.path) } : f)),
    excluded: cfg.excluded.map((e) => (isUnderFolder(from, e.path) ? { ...e, path: remap(e.path) } : e)),
  });
}

/** 单篇笔记改名：例外记录的路径跟着改（只改完全相等的那条） */
export function renameExclusionInConfig(cfg: AutoConfig, oldPath: string, newPath: string): AutoConfig {
  if (!cfg.excluded.some((e) => e.path === oldPath)) return cfg;
  return normalizeAutoConfig({
    ...cfg,
    excluded: cfg.excluded.map((e) => (e.path === oldPath ? { ...e, path: newPath } : e)),
  });
}

/** 写排除记录（已存在的跳过）；归属自动按最深目录算 */
export function addExclusionsToConfig(
  cfg: AutoConfig,
  paths: readonly string[],
  reason: 'delete' | 'manual',
  now = Date.now(),
): AutoConfig {
  const have = new Set(cfg.excluded.map((e) => e.path));
  const fresh: AutoExclusion[] = [];
  for (const raw of paths) {
    const path = String(raw ?? '').trim();
    if (!path || have.has(path)) continue;
    have.add(path);
    fresh.push({ path, folderId: folderOfPath(cfg, path)?.id ?? null, reason, at: now });
  }
  if (!fresh.length) return cfg;
  return normalizeAutoConfig({ ...cfg, excluded: [...cfg.excluded, ...fresh] });
}

export function removeExclusionFromConfig(cfg: AutoConfig, path: string): AutoConfig {
  const next = cfg.excluded.filter((e) => e.path !== path);
  if (next.length === cfg.excluded.length) return cfg;
  return normalizeAutoConfig({ ...cfg, excluded: next });
}

export function clearOrphanExclusionsFromConfig(cfg: AutoConfig): AutoConfig {
  const next = cfg.excluded.filter((e) => e.folderId !== null);
  if (next.length === cfg.excluded.length) return cfg;
  return normalizeAutoConfig({ ...cfg, excluded: next });
}

/** 笔记移出所有监控目录后，例外记录没有意义了（回到目录时会重新按新笔记处理） */
export function dropOutOfScopeExclusions(cfg: AutoConfig): AutoConfig {
  const next = cfg.excluded.filter((e) => folderOfPath(cfg, e.path) !== null);
  if (next.length === cfg.excluded.length) return cfg;
  return normalizeAutoConfig({ ...cfg, excluded: next });
}

/** 记一次成功加入（跨月先归零） */
export function recordFolderAdds(cfg: AutoConfig, folderId: string, count: number, now = Date.now()): AutoConfig {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (!n) return cfg;
  const key = monthKeyOf(now);
  return normalizeAutoConfig({
    ...cfg,
    folders: cfg.folders.map((f) => {
      if (f.id !== folderId) return f;
      const monthBase = f.monthKey === key ? Number(f.monthAdded) || 0 : 0;
      return {
        ...f,
        addedTotal: (Number(f.addedTotal) || 0) + n,
        monthKey: key,
        monthAdded: monthBase + n,
      };
    }),
  });
}

/** 旧字段镜像：降级回旧版本时仍能读到目录与例外 */
export function legacyFieldsOf(cfg: AutoConfig): { reviewWatchedFolders: string[]; reviewExcludedNotes: string[] } {
  return {
    reviewWatchedFolders: cfg.folders.map((f) => f.path),
    reviewExcludedNotes: cfg.excluded.map((e) => e.path),
  };
}

/**
 * 启动迁移：把旧字段写进新结构，之后运行期只认新结构。
 * 返回是否改动了设置（调用方据此决定要不要落盘）。
 */
export function migrateAutoSettings(settings: AutoConfigSource): boolean {
  if (Number(settings.reviewAutoVersion) >= AUTO_CONFIG_VERSION) {
    return false;
  }
  const cfg = readAutoConfig(settings);
  settings.reviewAutoVersion = AUTO_CONFIG_VERSION;
  settings.reviewAutoFolders = cfg.folders;
  settings.reviewAutoPolicy = cfg.policy;
  settings.reviewAutoExcluded = cfg.excluded;
  const legacy = legacyFieldsOf(cfg);
  settings.reviewWatchedFolders = legacy.reviewWatchedFolders;
  settings.reviewExcludedNotes = legacy.reviewExcludedNotes;
  return true;
}
