/* ============================================================
 * bz Review · 激活码停用名单（src/data/revoked.ts）
 *
 * 激活码是**离线签名**的：签名只证明「这枚码是作者发的」，证明不了
 * 「它现在还有效」。退款、公开分享、倒卖出去的码，签名全都合法。
 * 停用名单补的就是这一段——作者把码号写进公开的 docs/revoked.json，
 * 插件联网取回来，命中就降级。
 *
 * 三条硬约束（与 bz Reader 同口径）：
 *   1. **只存码号，不存码原文**：名单是公开文件，贴原文等于把码公开。
 *      老码（BZR1，payload 里没有 id）退回存码的摘要。
 *   2. **必须验签**：否则代理 / 机场 / 公共 WiFi 能塞一份假名单，把所有
 *      付费用户打回基础版——那是比盗版更糟的事故。验签不过一律当「没拉到」。
 *   3. **拉不到就放行**：离线用户本来就不该被这道门卡住。代价是「屏蔽
 *      两个域名」就能绕过，这是离线授权的天花板，不假装能补。
 *
 * ── 名单装两种码号（2026-11-22 定） ─────────────────────────────
 * Review 能激活两类码，所以它的名单要同时认这两种号：
 *   · `REV-2026-0001`  Review 自己发的码（BZP2 前缀）
 *   · `BZR-AF-2026-0176` 赞助人 / 专属定制码（BZR2 前缀，与 Reader 通用）
 *
 * 赞助人码一枚能在两个插件都激活，**封它得在两边名单各写一次**：
 * Review 这份管 Review 的降级，Reader 那份管 Reader 的降级。只写一边
 * 不是「封了一半」，是「看起来封了、其实另一个插件照常用」——比不封更糟。
 * `scripts/revoke-license.mjs` 看到 `BZR-` 开头会提醒这件事。
 *
 * 本地只存两样东西：
 *   · `code`——当前已被判死的那枚码原文。断网重启也能立刻降级，并且
 *     它让这枚码「贴不回来」（激活入口先查这里，不必等网络）。
 *   · `at`——见过的最大名单版本。防重放：拿一份几天前的旧名单回来，
 *     被封的码会复活，所以旧名单直接丢掉。
 * 名单内容本身不落盘：每次启动重拉。
 * ============================================================ */
import { requestUrl } from 'obsidian';
import { b64urlToBytes, parseLicense, verifySignedBytes } from './license';
import { TIMEOUT_JSON_MS, proxyUrl, withBust } from './remote-source';
import { BUILTIN_REVOKED_IDS, BUILTIN_REVOKED_UPDATED_AT } from './revoked-builtin';
import { noteServerDateHeader } from './trusted-clock';

const GITHUB_RAW = 'https://raw.githubusercontent.com/yeshimei/bz-review/master/docs/revoked.json';
const GITEE_RAW = 'https://gitee.com/ntbl/bz-review/raw/master/docs/revoked.json';

/** 三条源：GitHub、反代、码云（2026-11-29），顺序即优先级 */
export const REVOKED_URLS: readonly string[] = [GITHUB_RAW, proxyUrl(GITHUB_RAW), GITEE_RAW];

/** 三条下载通道，顺序固定；实际拉取就是并发全发 */
export function revokedOrder(): readonly string[] {
  return REVOKED_URLS;
}

/** 本地状态键。带版本号：将来换结构时老状态自动作废 */
export const REVOKED_STATE_KEY = 'bz-review:revoked:v1';

/**
 * 自动核对的间隔（与 Reader 同口径）：只在启动时查一次，**24 小时内不重复**。
 *
 * 反复启停 Obsidian、切库、插件重载都不该把两个 CDN 当接口刷。用户想立刻
 * 生效就点设置页那枚「核对」——那条路 force，不走这个间隔。
 */
export const REVOKED_CHECK_GAP_MS = 24 * 60 * 60 * 1000;

/** 激活与后台共用同一个上限（2026-11-29）：小 JSON 统一 15 秒 */
export const REVOKED_ACTIVATE_TIMEOUT_MS = TIMEOUT_JSON_MS;

/** 后台拉取沿用同一个值；拉不到不打扰任何人 */
const FETCH_TIMEOUT_MS = TIMEOUT_JSON_MS;

/** 老码摘要长度（sha256 十六进制前 16 位 = 64 bit，够防撞） */
const HASH_LEN = 16;

/** 名单结构。`sig` 覆盖固定拼接串，不签 JSON 原文（换行与键序都会漂） */
export interface RevokedDoc {
  v: 1;
  updatedAt: number;
  ids: string[];
  hashes: string[];
  sig: string;
  /**
   * 签名覆盖的**原始**数组（2026-11-28，与 Reader 同口径）。
   *
   * `ids` / `hashes` 是过滤后的匹配集；签名按原文数组算——生产端签名
   * 脚本不过滤，运行时若先丢坏条目再验签，一条写错的码号就会让整份
   * 名单验签失败、所有人激活被拒。缺省时退回 `ids` / `hashes`。
   */
  signIds?: string[];
  signHashes?: string[];
}

export type RevokedHttp = (
  url: string,
  timeoutMs: number,
) => Promise<string | RevokedHttpError | null>;

/** clear = 名单拉到了且没有这枚码；hit = 命中；unknown = 没拉到 / 验签不过 / 旧名单；skipped = 24 小时内已经查过 */
export type RevokedVerdict = 'clear' | 'hit' | 'unknown' | 'skipped';

/** 拉取失败的结构化原因：offline = 本机没网；source = 源回了但不可用 / 超时 */
export type RevokedFail = 'offline' | 'source';

export interface RevokedHttpError {
  error: RevokedFail;
}

/** 上次核对失败的原因（内存态，设置页用）；核对成功即清零 */
let lastFailure: RevokedFail | null = null;

export function revokedLastFailure(): RevokedFail | null {
  return lastFailure;
}

interface State {
  /** 已被判死的码原文；空 = 没有 */
  code: string;
  /** 见过的最大名单版本（updatedAt） */
  at: number;
  /** 上次成功拉到名单的时刻（0 = 从没成功过）：24 小时节流用它 */
  checkedAt: number;
  /**
   * 这枚码被判死的时刻（0 = 没判死过）。与 `at` 不是一回事：
   * `at` 是名单版本号，用来防重放；这个才是「什么时候被停的」，
   * 探针要靠它算「封了几天了、还有几台在用」。
   */
  deadAt: number;
}

const EMPTY: State = { code: '', at: 0, checkedAt: 0, deadAt: 0 };

let cached: State | null = null;
let inflight: Promise<RevokedVerdict> | null = null;

/**
 * 正式存储后端（2026-11-28）：指向 data.json，与授权状态同口径。
 *
 * 只清 localStorage 不该让「已判死」这件事消失：换机、清缓存、同步时
 * 至少还有一份正式数据。宿主启动时注入；纯函数测试传 null 退回 localStorage。
 */
export interface RevokedBackend {
  read(): unknown;
  write(raw: { code: string; at: number; checkedAt: number; deadAt: number }): void;
}

let backend: RevokedBackend | null = null;

export function setRevokedBackend(b: RevokedBackend | null): void {
  backend = b;
  cached = null;
}

/* ── 本地状态 ─────────────────────────────────────────────── */

function stateOf(o: Partial<State> | null | undefined): State {
  return {
    code: typeof o?.code === 'string' ? o.code : '',
    at: typeof o?.at === 'number' && Number.isFinite(o.at) && o.at > 0 ? o.at : 0,
    checkedAt:
      typeof o?.checkedAt === 'number' && Number.isFinite(o.checkedAt) && o.checkedAt > 0
        ? o.checkedAt
        : 0,
    deadAt:
      typeof o?.deadAt === 'number' && Number.isFinite(o.deadAt) && o.deadAt > 0 ? o.deadAt : 0,
  };
}

function readState(): State {
  /* 先读 data.json：它是真相，localStorage 只是换机 / 清缓存后的兜底 */
  try {
    const raw = backend?.read();
    /* 对象即真相（哪怕是全零：那表示已清空，不能让旧 localStorage 复活） */
    if (raw && typeof raw === 'object') return stateOf(raw as Partial<State>);
  } catch {
    /* 读文件失败：退回 localStorage */
  }
  try {
    const raw = window.localStorage.getItem(REVOKED_STATE_KEY);
    if (!raw) return EMPTY;
    return stateOf(JSON.parse(raw) as Partial<State> | null);
  } catch {
    return EMPTY;
  }
}

function writeState(s: State): void {
  try {
    backend?.write({
      code: s.code,
      at: s.at,
      checkedAt: s.checkedAt,
      deadAt: s.deadAt,
    });
  } catch {
    /* 宿主写内存失败不该拦住判定 */
  }
  try {
    window.localStorage.setItem(REVOKED_STATE_KEY, JSON.stringify(s));
  } catch {
    /* 隐私模式 / 无 localStorage：本次会话内存里还有，写不进去不算错误 */
  }
}

function st(): State {
  if (!cached) cached = readState();
  return cached;
}

/** 在当前状态上改几个字段，四件套只在一处列，别每处手抄一遍 */
function stateWith(patch: Partial<State>): State {
  return { ...st(), ...patch };
}

/** 统一落盘：内存与 localStorage 一步不落 */
function commitState(next: State): void {
  cached = next;
  writeState(next);
}

/** 当前已被判死的码（同步，给 entitlement 的每帧判定用） */
export function revokedCode(): string {
  return st().code;
}

/** 见过的最大名单版本（0 = 从没拉到过） */
export function revokedSeenAt(): number {
  return st().at;
}

/** 上次成功核对名单的时刻（0 = 从没成功过） */
export function revokedCheckedAt(): number {
  return st().checkedAt;
}

/** 记下这枚码已停用。`at` 只往大里走，别被旧名单顶回去 */
export function markRevoked(code: string, at: number): void {
  const cur = st();
  const clean = code.trim();
  commitState(
    stateWith({
      code: clean,
      at: Math.max(at, cur.at),
      /* 同一枚码再判一次不刷新时刻：探针要的是「第一次被判死是什么时候」 */
      deadAt: cur.code === clean && cur.deadAt > 0 ? cur.deadAt : Date.now(),
    }),
  );
}

/** 解封（名单里已经没有这枚码了）：清掉码，但版本号留着防重放 */
export function clearRevoked(): void {
  if (!st().code) return;
  commitState(stateWith({ code: '', deadAt: 0 }));
}

/** 这枚码被判死的时刻（0 = 没判死过） */
export function revokedDeadAt(): number {
  return st().deadAt;
}

/* ── 解析与验签 ───────────────────────────────────────────── */

/**
 * 签名覆盖的固定串。两端必须一字不差，所以**不用 JSON 原文**——
 * 键序、缩进、换行只要有一处不同，验签就会永远过不去。
 * 两份数组各排一次序：作者手改名单时顺序无关。
 *
 * 前缀沿用 Reader 的 `bzr-revoked`：签名串只是两端约定，两个仓库共用
 * 同一份脚本逻辑（私钥不同，名单不可互换），改前缀只会多一处不一致的来源。
 */
export function revokedSignText(
  doc: Pick<RevokedDoc, 'v' | 'updatedAt' | 'ids' | 'hashes' | 'signIds' | 'signHashes'>,
): string {
  /* 大小写也在这里抹平：作者手写名单时可能写小写，解析端会转成大写，
     两端各转一次才是同一个串——否则「名单写小写、签名照小写签」，
     验签时用大写重算就永远过不去。 */
  /* 验签用**原文数组**：过滤只用于匹配，不能先把坏条目丢掉再算签名串，
     否则一条写错的码号会让整份名单验不过（2026-11-28）。 */
  const ids = (doc.signIds ?? doc.ids).map((x) => x.trim().toUpperCase()).sort();
  const hashes = (doc.signHashes ?? doc.hashes).map((x) => x.trim().toLowerCase()).sort();
  return ['bzr-revoked', String(doc.v), String(doc.updatedAt), ids.join(','), hashes.join(',')].join(
    '\n',
  );
}

/**
 * 码号形态：`REV-2026-0001`（Review 自己）或 `BZR-AF-2026-0176`（赞助人码）。
 *
 * 两种前缀都要认——认不出 `BZR-` 就等于赞助人码在 Review 里封不掉，
 * 而那恰好是唯一一种「一枚码两插件通用」的码。
 */
const ID_RE = /^(BZR|REV)-[A-Z0-9][A-Z0-9-]{2,39}$/;
const HASH_RE = /^[0-9a-f]{16,64}$/;

/**
 * 远端文本 → 名单。`null` = 整份不可用。
 *
 * 单条坏（码号格式不对 / 摘要不是十六进制）只丢那一条，不整份作废；
 * 空数组合法（真的没人被封）。`sig` 缺了整份不可用——没签名的名单
 * 一分钱都不值。
 *
 * 注意：签名覆盖的是**原文**数组（signIds / signHashes），过滤后的
 * ids / hashes 只用于匹配。这样名字里一条写错只影响它自己，不会让
 * 整份名单验签失败（2026-11-28）。
 */
export function parseRevoked(raw: unknown): RevokedDoc | null {
  let doc: unknown = raw;
  if (typeof raw === 'string') {
    try {
      doc = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const o = doc as Record<string, unknown>;
  if (o.v !== 1) return null;
  if (typeof o.updatedAt !== 'number' || !Number.isFinite(o.updatedAt) || o.updatedAt <= 0) return null;
  if (!Array.isArray(o.ids) || !Array.isArray(o.hashes)) return null;
  if (typeof o.sig !== 'string' || !o.sig) return null;

  const signIds: string[] = [];
  for (const x of o.ids) {
    if (typeof x === 'string') signIds.push(x.trim().toUpperCase());
  }
  const ids: string[] = [];
  for (const id of signIds) {
    if (!ID_RE.test(id) || ids.includes(id)) continue;
    ids.push(id);
  }
  const signHashes: string[] = [];
  for (const x of o.hashes) {
    if (typeof x === 'string') signHashes.push(x.trim().toLowerCase());
  }
  const hashes: string[] = [];
  for (const h of signHashes) {
    if (!HASH_RE.test(h) || hashes.includes(h)) continue;
    hashes.push(h);
  }
  return { v: 1, updatedAt: o.updatedAt, ids, hashes, sig: o.sig, signIds, signHashes };
}

/** 验签。任何异常都算「不过」，不能把「验不了」当成「验过了」 */
export async function verifyRevoked(doc: RevokedDoc): Promise<boolean> {
  try {
    const bytes = new TextEncoder().encode(revokedSignText(doc));
    return await verifySignedBytes(bytes, b64urlToBytes(doc.sig));
  } catch {
    return false;
  }
}

/** 码原文的 sha256 前 16 位：老码没有码号，只能按摘要封 */
export async function codeHash(code: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code.trim()));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, HASH_LEN);
}

/**
 * 这枚码在不在名单里。
 *
 * 新码按码号比（大小写不敏感）；BZR1 老码没有 id，退回摘要。
 * 名单里两条都没写时直接 false，连摘要都不用算。
 */
export async function revokedHit(code: string, doc: RevokedDoc): Promise<boolean> {
  const payload = parseLicense(code)?.payload;
  const id = typeof payload?.id === 'string' ? payload.id.trim().toUpperCase() : '';
  if (id) return doc.ids.includes(id);
  if (doc.hashes.length === 0) return false;
  return doc.hashes.includes(await codeHash(code));
}

/**
 * 内置名单（随包发布的那份快照）是否命中。**同步**，给每帧判定用。
 *
 * 闸门：设备已经拿到过不早于内置版本的线上名单（`revokedSeenAt() >=
 * BUILTIN_REVOKED_UPDATED_AT`）时直接返回 false，以联网结果为准。
 * 这是解封的唯一出口——内置名单只能加不能减，没有这道闸门，被解封的
 * 用户会被旧版本永久锁死。
 *
 * 这份名单除了 Review 自己的 `REV-` 号，还合并了 bz-reader 的 `BZR-` 号
 * （赞助人码一枚两插件通用，封的时候必须两边都到）。合并发生在生成期，
 * 见 scripts/gen-revoked-builtin.mjs。
 *
 * 只认码号：老码（BZP1 / BZR1）没有 id，摘要要异步算，交给联网名单那条路。
 */
export function builtinRevokedHit(code: string): boolean {
  const clean = code.trim();
  if (!clean) return false;
  if (!BUILTIN_REVOKED_UPDATED_AT) return false;
  if (revokedSeenAt() >= BUILTIN_REVOKED_UPDATED_AT) return false;
  const payload = parseLicense(clean)?.payload;
  const id = typeof payload?.id === 'string' ? payload.id.trim().toUpperCase() : '';
  if (!id) return false;
  return BUILTIN_REVOKED_IDS.includes(id);
}

/* ── 拉取 ─────────────────────────────────────────────────── */

/** `?t=` 破缓存：两个域名各自会缓存一份，旧名单会把已封的码救活 */
function bust(url: string): string {
  return withBust(url);
}

/** 本机是否明确处于断网状态（拿不到浏览器 API 就当没断） */
function offlineNow(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch {
    return false;
  }
}

/**
 * 把请求异常归成「本机没网」或「源不可达」。
 *
 * 只认明确的断网错误码；其余一律算源的问题——宁可让用户看「源不可达」，
 * 也不要在有网时冤枉他的网络。
 */
function failureOf(error: unknown): RevokedFail {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  if (
    /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ERR_PROXY_CONNECTION_FAILED/i.test(
      msg,
    )
  ) {
    return 'offline';
  }
  return offlineNow() ? 'offline' : 'source';
}

async function requestText(
  url: string,
  timeoutMs: number,
): Promise<string | RevokedHttpError | null> {
  let timer: number | null = null;
  try {
    /* 超时算源不可达：本机没网时通常直接报错，不会拖满超时 */
    const timeout = new Promise<RevokedHttpError>((resolve) => {
      timer = window.setTimeout(() => resolve({ error: 'source' }), timeoutMs);
    });
    const req = requestUrl({ url, method: 'GET', throw: false })
      .then((resp) => {
        if (!resp || resp.status < 200 || resp.status >= 300) {
          return { error: offlineNow() ? ('offline' as const) : ('source' as const) };
        }
        /* 顺手校时：停用名单是激活时必经的联网请求，响应头的 Date 是
           不受本地系统时钟影响的真实时间。拿它把可信时间的锚点顶正，
           「激活前先把时间调早」就绕不过去了。拿不到也不影响名单判定。 */
        noteServerDateHeader(resp.headers);
        return resp.text;
      })
      .catch((error: unknown) => ({ error: failureOf(error) }));
    return await Promise.race([req, timeout]);
  } catch (error) {
    return { error: failureOf(error) };
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

let http: RevokedHttp = requestText;

/**
 * 三条源并发，**第一份可信的名单到了就用**（2026-12-01 改）。
 *
 * 原来等三条全齐再取 `updatedAt` 最大，正确性优先；真机上 GitHub raw 连不上
 * 会把 requestUrl 拖满 15s，码云 0.7s 就回，于是每次激活都卡十几秒。现在改为
 * 先回者胜，但「可信」仍卡三道，速度换来的不是放行尺度：
 *   · 验签不过 → 当没拉到（防代理 / 公共 WiFi 塞假名单）；
 *   · `updatedAt` 早于内置名单版本 → 当没拉到（防旧名单把已封的码救活）；
 *   · 其余源的失败照常归类，供设置页区分「没网」和「源不可达」。
 * 本地已封码时的旧名单闸门仍在 `checkRevoked`，双保险。
 */
async function pull(timeoutMs: number): Promise<RevokedDoc | null> {
  return new Promise((resolve) => {
    let settled = false;
    let remaining = REVOKED_URLS.length;
    let sawOffline = false;
    let sawSource = false;

    const finish = (doc: RevokedDoc | null): void => {
      if (settled) return;
      settled = true;
      lastFailure = doc ? null : sawOffline && !sawSource ? 'offline' : 'source';
      resolve(doc);
    };

    for (const url of REVOKED_URLS) {
      void http(bust(url), timeoutMs)
        .catch((error: unknown) => ({ error: failureOf(error) }))
        .then(async (result) => {
          if (settled) return;
          if (typeof result === 'string') {
            const doc = parseRevoked(result);
            if (
              doc &&
              (await verifyRevoked(doc)) &&
              doc.updatedAt >= Math.max(BUILTIN_REVOKED_UPDATED_AT, revokedSeenAt())
            ) {
              finish(doc);
              return;
            }
            sawSource = true;
          } else if (result?.error === 'offline') {
            sawOffline = true;
          } else {
            sawSource = true;
          }
          remaining -= 1;
          if (remaining === 0) finish(null);
        });
    }
  });
}

/* ── 对外 ─────────────────────────────────────────────────── */

/**
 * 拉一次名单并判定这枚码。**激活入口用它，不节流**。
 *
 * unknown 的语义是「这次没结论」，不是「这枚码有问题」：网络挂了、两个源
 * 都没回、验签不过、拿到的比本地见过的还旧——全都归这里。调用方按「必须
 * 联网」处理，但不要在界面上说「码无效」。
 */
export async function checkRevoked(
  code: string,
  timeoutMs = REVOKED_ACTIVATE_TIMEOUT_MS,
): Promise<RevokedVerdict> {
  const clean = code.trim();
  if (!clean) return 'unknown';

  const doc = await pull(timeoutMs);
  if (!doc) return 'unknown';

  const seen = revokedSeenAt();
  /* 旧名单：拿一份几天前的合法名单回来就能让已封的码复活，直接丢掉 */
  if (doc.updatedAt < seen) {
    lastFailure = 'source';
    return 'unknown';
  }

  /* 拉到可用的名单 = 这次核对成功：版本号与「上次核对时间」一起更新。
     24 小时节流只看 checkedAt，所以失败（网络/验签/旧名单）不会把下一次
     自动核对推迟一天。 */
  commitState(stateWith({ at: Math.max(seen, doc.updatedAt), checkedAt: Date.now() }));

  if (await revokedHit(clean, doc)) {
    markRevoked(clean, doc.updatedAt);
    return 'hit';
  }
  /* 名单里已经没有它了（作者解封）：本地标记要跟着清，否则解封也回不来 */
  if (revokedCode() === clean) clearRevoked();
  return 'clear';
}

/**
 * 自动核对（启动时调一次）。**24 小时内不重复**：成功拉到过名单就把
 * checkedAt 写下来，插件反复加载、切库、重载都不会再打 CDN。
 *
 * `force` 给设置页那枚「核对」按钮用：用户主动要最新结果，跳过 24 小时。
 * 返回值里的 `skipped` = 这 24 小时内已经查过，不是失败。
 */
export async function refreshRevoked(
  code: string,
  opts: { force?: boolean } = {},
): Promise<RevokedVerdict> {
  if (inflight) return inflight;
  const clean = code.trim();
  if (!clean) return 'unknown';

  const now = Date.now();
  /* `since < 0` = 本地记的核对时刻比现在还晚（系统时间被调到过未来、
     或手改了 checkedAt）。这时**不能**当成「刚查过」——否则一次未来时间就把
     撤销名单永久冻住，被封的码永远不会再核对。负数一律重查。 */
  const since = now - revokedCheckedAt();
  if (!opts.force && since >= 0 && since < REVOKED_CHECK_GAP_MS) return 'skipped';

  inflight = (async () => {
    try {
      return await checkRevoked(clean, FETCH_TIMEOUT_MS);
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/* ── 测试 ─────────────────────────────────────────────────── */

/** 清空会话状态（**不动** localStorage：持久化用例要用它） */
export function _resetRevokedForTests(): void {
  cached = null;
  inflight = null;
  http = requestText;
  lastFailure = null;
}

/** 换掉 HTTP 通道（传 null 恢复生产实现） */
export function _setRevokedHttpForTests(fn: RevokedHttp | null): void {
  http = fn || requestText;
}
