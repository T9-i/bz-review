/* ============================================================
 * Review · bz reader 本机状态（core/reader-install.ts）
 *
 * 2026-11-29：**不再自己下载安装 bz reader**。自建安装器绕过社区插件市场，
 * 违反 Obsidian 的社区规则；未安装时设置页只负责把人送到第三方插件页，
 * 搜索词已经填好（core/plugin-market），装不装、装哪一版由用户自己点。
 *
 * 这里只剩三件本地事，一件都不联网：
 *   1. 读本机装没装、什么版本、启没启用（只读磁盘 + 宿主清单）；
 *   2. 已装但没启用时，帮用户点一下启用；
 *   3. 装好后打开它的书架。
 * ============================================================ */

/** bz-reader 的 Obsidian 插件 id（= 社区目录键 = 其 manifest.id） */
export const READER_PLUGIN_ID = 'bz-reader';

/** vault 里 bz reader 的落位状态 */
export interface ReaderInstallState {
  /** 插件 id（固定 bz-reader） */
  id: string;
  /** vault 相对插件目录（Obsidian 记录的真实目录优先，用户改过文件夹名也认） */
  dir: string;
  /** 装没装（以磁盘为准；Obsidian 内存清单只做补充） */
  installed: boolean;
  /** 磁盘上的版本（读不到 = 空串） */
  version: string;
  /** Obsidian 当前是否启用它 */
  enabled: boolean;
  /** 目录在、但 manifest.json 读不出/不是 bz-reader（半装或坏了，建议重装） */
  broken: boolean;
}

/* ==================== app 形状 ==================== */

interface AdapterLike {
  read?: (p: string) => Promise<string>;
  exists?: (p: string) => Promise<boolean>;
}

interface ManifestRecord {
  dir?: string;
  version?: string;
}

interface PluginsLike {
  manifests?: Record<string, ManifestRecord>;
  enabledPlugins?: Set<string> | string[];
  plugins?: Record<string, unknown>;
  loadManifests?: () => Promise<void> | void;
  enablePluginAndSave?: (id: string) => Promise<void>;
  enablePlugin?: (id: string) => Promise<void>;
  saveConfig?: () => Promise<void> | void;
}

function adapterOf(app: unknown): AdapterLike | null {
  return (app as { vault?: { adapter?: AdapterLike } })?.vault?.adapter ?? null;
}

function pluginsOf(app: unknown): PluginsLike | null {
  return (app as { plugins?: PluginsLike })?.plugins ?? null;
}

function configDirOf(app: unknown): string {
  /* 宿主一定给 vault.configDir；读不到就返回空，后面拼成 plugins/bz-reader，
     在库根下也能被 adapter 解析，不再硬编码 .obsidian。 */
  const raw = (app as { vault?: { configDir?: string } })?.vault?.configDir;
  return trimSlashes(String(raw || ''));
}

function trimSlashes(p: string): string {
  return String(p || '').replace(/^[\\/]+|[\\/]+$/g, '');
}

/* ==================== 状态读取 ==================== */

/**
 * bz reader 插件目录（vault 相对）。
 *
 * 与 core/plugin-path 对 bz 自己的解析同构，但**不能复用**它：那边有「注入运行中目录」
 * 一层，只对 bz 有效。这里按 Obsidian 的清单记录 → 标准位置两级——用户把文件夹改名成
 * 「阅读器」时 manifests['bz-reader'].dir 记着真路径，照标准位置写会凭空多出第二个插件。
 */
export function readerPluginDirOf(app: unknown): string {
  const fromManifests = trimSlashes(String(pluginsOf(app)?.manifests?.[READER_PLUGIN_ID]?.dir || ''));
  if (fromManifests) return fromManifests;
  const configDir = configDirOf(app);
  return configDir ? `${configDir}/plugins/${READER_PLUGIN_ID}` : `plugins/${READER_PLUGIN_ID}`;
}

/** Obsidian 是否启用了 bz reader（内部 API；拿不到就按「没启用」算，不影响已装判定） */
export function isReaderEnabled(app: unknown): boolean {
  const plugins = pluginsOf(app);
  if (!plugins) return false;
  const enabled = plugins.enabledPlugins;
  if (enabled && typeof (enabled as Set<string>).has === 'function') {
    return (enabled as Set<string>).has(READER_PLUGIN_ID);
  }
  if (Array.isArray(enabled)) return enabled.includes(READER_PLUGIN_ID);
  return !!plugins.plugins?.[READER_PLUGIN_ID];
}

/**
 * 读本机状态（只读磁盘 + 内存清单，不联网）。
 *
 * 两类真值都看：`app.plugins.manifests` 是 Obsidian 加载过的清单（用户改名目录后唯一
 * 记得真路径的地方），磁盘 manifest.json 是此刻的真实版本（刚装完还没 loadManifests
 * 时，内存里仍是旧版本）。文件读到以文件为准。
 */
export async function readReaderInstall(app: unknown): Promise<ReaderInstallState> {
  const record = pluginsOf(app)?.manifests?.[READER_PLUGIN_ID];
  const dir = readerPluginDirOf(app);
  const adapter = adapterOf(app);

  let installed = !!record;
  let version = String(record?.version || '').trim();
  let fileOk = false;

  if (adapter?.read) {
    try {
      const raw = await adapter.read(`${dir}/manifest.json`);
      const json = JSON.parse(raw) as { id?: string; version?: string };
      if (json && json.id === READER_PLUGIN_ID) {
        fileOk = true;
        installed = true;
        const v = String(json.version || '').trim();
        if (v) version = v;
      }
    } catch {
      /* 未安装 / 文件坏了：由下面的 broken 判据兜 */
    }
  }

  let dirExists = false;
  if (!fileOk && adapter?.exists) {
    try {
      dirExists = await adapter.exists(dir);
    } catch {
      dirExists = false;
    }
  }
  // **磁盘是唯一真值**：Obsidian 的内存清单可能还留着「目录已经被删掉」的旧记录
  // （2026-11-05 测试库实测），不查目录就会把「没装」报成「安装不完整」。
  if (adapter?.exists) installed = fileOk || dirExists;

  return {
    id: READER_PLUGIN_ID,
    dir,
    installed,
    version,
    enabled: isReaderEnabled(app),
    // 目录在却读不出 manifest：半装、写坏、或目录里躺着别人（展示上仍按「未安装」算）
    broken: !fileOk && installed,
  };
}

/**
 * 装好且可用（未装 / 半装都不算）。
 * 「装没装好」只有这一个判据：设置面板的按钮显隐、空态引导的入口都从这里取。
 */
export function isReaderHealthy(state: ReaderInstallState): boolean {
  return state.installed && !state.broken;
}

/* ==================== 启用 ==================== */

/**
 * 软加载：首次安装时 Obsidian 的内存清单还没有这个目录，不 refresh 就 enable 不到。
 * 任何一步失败都只降级成「已安装，请手动启用」——文件已经在磁盘上，说成失败反而误导。
 */
export async function enableReaderPlugin(app: unknown): Promise<boolean> {
  const plugins = pluginsOf(app);
  if (!plugins) return false;
  if (isReaderEnabled(app)) return true;
  try {
    if (typeof plugins.loadManifests === 'function') await plugins.loadManifests();
  } catch (e) {
    console.warn('[bz] bz reader 清单刷新失败（继续尝试启用）:', messageOf(e));
  }
  if (isReaderEnabled(app)) return true;
  try {
    if (typeof plugins.enablePluginAndSave === 'function') {
      await plugins.enablePluginAndSave(READER_PLUGIN_ID);
      return true;
    }
    if (typeof plugins.enablePlugin === 'function') {
      await plugins.enablePlugin(READER_PLUGIN_ID);
      await plugins.saveConfig?.();
      return true;
    }
  } catch (e) {
    console.warn('[bz] bz reader 自动启用失败（已装好，需手动启用）:', messageOf(e));
  }
  return false;
}

function messageOf(e: unknown): string {
  const m = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  return m.length > 160 ? `${m.slice(0, 160)}…` : m;
}

/**
 * 打开 bz Reader 书架。宿主刚启用插件时命令可能还没注册，调用方隔几百毫秒重试；
 * 这里只负责跑一次。
 */
export function openReaderShelf(app: unknown): boolean {
  const commands = (app as {
    commands?: {
      commands?: Record<string, unknown>;
      executeCommandById?: (id: string) => boolean;
    };
  }).commands;
  const table = commands?.commands;
  if (!table || !commands?.executeCommandById) return false;
  const target = 'bz-reader:open';
  if (!(target in table)) return false;
  return commands.executeCommandById(target);
}
