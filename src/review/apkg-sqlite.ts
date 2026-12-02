/* ============================================================
 * bz · 纯 TS 的 SQLite 只读读取（review/apkg-sqlite.ts）
 *
 * 为什么不用 node:sqlite / better-sqlite3：Obsidian 移动端没有 Node 原生模块，
 * 而 .apkg 必须在手机端也能读。这里只实现「按表名扫 B-tree」这一条路：
 *   · 读 sqlite_master 找 root page 与 CREATE TABLE；
 *   · 走 table b-tree（13/5）与 index b-tree（10/2，WITHOUT ROWID 表）；
 *   · 支持 overflow page、UTF-8/UTF-16 文本、整数/浮点/blob/null；
 *   · 不执行 SQL、不写、不碰索引查询。
 *
 * 范围刻意窄：apkg 里的 notes/cards/decks/notetypes/fields/templates/revlog
 * 全是普通表，不需要 join、排序、表达式。读不出的结构直接抛错，别静默少卡。
 * ============================================================ */

export type SqlValue = string | number | null | Uint8Array;
export type SqlRow = Record<string, SqlValue>;

export interface SqliteTable {
  name: string;
  columns: string[];
  rows: SqlRow[];
  /** 调试用：root page 与 b-tree 类型 */
  rootPage: number;
  withoutRowid: boolean;
}

const SQLITE_MAGIC = 'SQLite format 3\u0000';
const MASTER_COLUMNS = ['type', 'name', 'tbl_name', 'rootpage', 'sql'];

/* SQLite 的页头、cell 指针、页号全是**大端**（与 zip 的小端不同） */
function u16(b: Uint8Array, o: number): number {
  return ((b[o] << 8) | b[o + 1]) >>> 0;
}

function u32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function readVarint(b: Uint8Array, at: number): { value: number; length: number } {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    if (at + i >= b.length) throw new Error('sqlite: varint 越界');
    const byte = b[at + i];
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return { value, length: i + 1 };
  }
  if (at + 8 >= b.length) throw new Error('sqlite: varint 越界');
  value = value * 256 + b[at + 8];
  return { value, length: 9 };
}

function readSigned(b: Uint8Array, at: number, length: number): number {
  let value = 0;
  for (let i = 0; i < length; i++) value = value * 256 + b[at + i];
  if (length > 0 && (b[at] & 0x80) !== 0) value -= Math.pow(2, length * 8);
  return value;
}

function decodeText(b: Uint8Array, encoding: number): string {
  if (encoding === 1) return new TextDecoder('utf-8').decode(b);
  if (encoding === 2) return new TextDecoder('utf-16le').decode(b);
  if (encoding === 3) {
    /* TextDecoder('utf-16be') 在部分旧 WebView 没有；手动换字节序兜底 */
    try {
      return new TextDecoder('utf-16be').decode(b);
    } catch {
      const swapped = new Uint8Array(b.length);
      for (let i = 0; i + 1 < b.length; i += 2) {
        swapped[i] = b[i + 1];
        swapped[i + 1] = b[i];
      }
      return new TextDecoder('utf-16le').decode(swapped);
    }
  }
  return new TextDecoder('utf-8').decode(b);
}

/* ---------------- CREATE TABLE 解析 ---------------- */

function skipSpace(sql: string, at: number): number {
  while (at < sql.length && /\s/.test(sql[at])) at += 1;
  return at;
}

function readIdentifier(sql: string, at: number): { name: string; end: number } {
  const first = sql[at];
  if (first === '"' || first === '`' || first === '[') {
    const close = first === '[' ? ']' : first;
    let i = at + 1;
    let name = '';
    while (i < sql.length) {
      if (sql[i] === close) {
        if (close !== ']' && sql[i + 1] === close) {
          name += close;
          i += 2;
          continue;
        }
        return { name, end: i + 1 };
      }
      name += sql[i];
      i += 1;
    }
    return { name, end: sql.length };
  }
  const m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(at));
  if (!m) return { name: '', end: at };
  return { name: m[0], end: at + m[0].length };
}

/** 从 CREATE TABLE SQL 里取列名；跳过 PRIMARY/UNIQUE/CHECK/FOREIGN/CONSTRAINT。 */
export function parseColumns(sql: string | null): string[] {
  if (!sql) return [];
  /* Anki 的建表 SQL 带 /* 0 *\/ 这类列号注释；不去掉，readIdentifier 会从
     「/」开始读、除第一列外全部被跳过（真实 MarginNote 包踩过）。 */
  const clean = sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
  sql = clean;
  const open = clean.indexOf('(');
  if (open < 0) return [];
  let depth = 0;
  let quote = '';
  let close = -1;
  for (let i = open; i < sql.length; i++) {
    const c = sql[i];
    if (quote) {
      if (c === quote) {
        if (sql[i + 1] === quote && quote !== ']') i += 1;
        else quote = '';
      }
      continue;
    }
    if (c === '"' || c === "'" || c === '`' || c === '[') {
      quote = c === '[' ? ']' : c;
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) return [];
  const body = sql.slice(open + 1, close);
  const defs: string[] = [];
  let part = '';
  depth = 0;
  quote = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      part += c;
      if (c === quote) {
        if (body[i + 1] === quote && quote !== ']') {
          part += body[i + 1];
          i += 1;
        } else quote = '';
      }
      continue;
    }
    if (c === '"' || c === "'" || c === '`' || c === '[') {
      quote = c === '[' ? ']' : c;
      part += c;
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    if (c === ',' && depth === 0) {
      defs.push(part);
      part = '';
    } else {
      part += c;
    }
  }
  if (part.trim()) defs.push(part);

  const cols: string[] = [];
  for (const raw of defs) {
    const def = raw.trim();
    if (!def) continue;
    if (/^(PRIMARY|UNIQUE|CHECK|FOREIGN|CONSTRAINT)\b/i.test(def)) continue;
    const id = readIdentifier(def, skipSpace(def, 0));
    if (id.name) cols.push(id.name);
  }
  return cols;
}

/* ---------------- B-tree 读取 ---------------- */

interface MasterRow {
  type: string;
  name: string;
  rootPage: number;
  sql: string | null;
}

class SqliteReader {
  private readonly bytes: Uint8Array;
  private readonly pageSize: number;
  private readonly usable: number;
  private readonly encoding: number;
  private masterCache: MasterRow[] | null = null;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    if (bytes.length < 100) throw new Error('sqlite: 文件太小');
    const magic = new TextDecoder('latin1').decode(bytes.subarray(0, 16));
    if (magic !== SQLITE_MAGIC) throw new Error('sqlite: 文件头不是 SQLite 3');
    const rawPageSize = (bytes[16] << 8) | bytes[17];
    const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
    if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) {
      throw new Error(`sqlite: 页大小异常 ${pageSize}`);
    }
    if (bytes.length < pageSize) throw new Error('sqlite: 文件不足一页');
    const reserved = bytes[20];
    const usable = pageSize - reserved;
    if (usable < 480) throw new Error('sqlite: 可用页太小');
    this.pageSize = pageSize;
    this.usable = usable;
    /* SQLite 文件头的页大小/文本编码都是大端 */
    const enc = (bytes[56] << 24) | (bytes[57] << 16) | (bytes[58] << 8) | bytes[59];
    this.encoding = enc === 0 ? 1 : enc;
    if (this.encoding < 1 || this.encoding > 3) throw new Error(`sqlite: 文本编码异常 ${enc}`);
  }

  private pageBase(pageNo: number): number {
    const base = (pageNo - 1) * this.pageSize;
    if (pageNo < 1 || base + this.pageSize > this.bytes.length) {
      throw new Error(`sqlite: 页号越界 ${pageNo}`);
    }
    return base;
  }

  private pageType(pageNo: number): number {
    const base = this.pageBase(pageNo);
    return this.bytes[base + (pageNo === 1 ? 100 : 0)];
  }

  private headerOffset(pageNo: number): number {
    return pageNo === 1 ? 100 : 0;
  }

  /** 读一条 payload（含 overflow 链）。`tableLeaf` 决定 local 容量公式。 */
  private readPayload(pageNo: number, cellAt: number, payloadLen: number, tableLeaf: boolean): Uint8Array {
    const U = this.usable;
    const maxLocal = tableLeaf
      ? U - 35
      : Math.floor(((U - 12) * 64) / 255) - 23;
    const minLocal = Math.floor(((U - 12) * 32) / 255) - 23;

    let local = payloadLen;
    if (payloadLen > maxLocal) {
      const k = minLocal + ((payloadLen - minLocal) % (U - 4));
      local = k <= maxLocal ? k : minLocal;
    }
    if (local > payloadLen) local = payloadLen;

    if (local === payloadLen) return this.bytes.slice(cellAt, cellAt + payloadLen);

    const out = new Uint8Array(payloadLen);
    out.set(this.bytes.subarray(cellAt, cellAt + local), 0);
    let written = local;
    let next = u32(this.bytes, cellAt + local);
    const seen = new Set<number>();
    while (written < payloadLen) {
      if (next === 0) throw new Error('sqlite: overflow 链提前结束');
      if (seen.has(next)) throw new Error('sqlite: overflow 链成环');
      seen.add(next);
      const base = this.pageBase(next);
      const take = Math.min(this.usable - 4, payloadLen - written);
      out.set(this.bytes.subarray(base + 4, base + 4 + take), written);
      written += take;
      next = u32(this.bytes, base);
    }
    return out;
  }

  private decodeRecord(payload: Uint8Array, columns: string[], rowid?: number): SqlRow {
    const headerSize = readVarint(payload, 0);
    const types: number[] = [];
    let at = headerSize.length;
    while (at < headerSize.value) {
      const t = readVarint(payload, at);
      types.push(t.value);
      at += t.length;
    }
    const row: SqlRow = {};
    let valueAt = headerSize.value;
    for (let i = 0; i < types.length; i++) {
      const st = types[i];
      let value: SqlValue = null;
      if (st === 0) {
        value = null;
      } else if (st >= 1 && st <= 6) {
        /* SQLite 的 serial type 5 是 6 字节整数、6 是 8 字节，不是「5 字节 / 6 字节」；
           真实 Anki 包的 mod/scm 用 48 位整数，按 5 字节读会把后面字段整体错位。 */
        const width = st === 5 ? 6 : st === 6 ? 8 : st;
        value = readSigned(payload, valueAt, width);
        valueAt += width;
      } else if (st === 7) {
        if (valueAt + 8 > payload.length) throw new Error('sqlite: float 越界');
        const view = new DataView(payload.buffer, payload.byteOffset + valueAt, 8);
        value = view.getFloat64(0, false);
        valueAt += 8;
      } else if (st === 8) {
        value = 0;
      } else if (st === 9) {
        value = 1;
      } else if (st === 10 || st === 11) {
        value = null;
      } else {
        const len = st % 2 === 0 ? (st - 12) / 2 : (st - 13) / 2;
        if (valueAt + len > payload.length) throw new Error('sqlite: 字段越界');
        const raw = payload.subarray(valueAt, valueAt + len);
        value = st % 2 === 0 ? new Uint8Array(raw) : decodeText(raw, this.encoding);
        valueAt += len;
      }
      const name = columns[i];
      if (name) row[name] = value;
    }
    /* INTEGER PRIMARY KEY 是 rowid 的别名：SQLite 在记录里存 NULL，值在 rowid。
       不补回来，notes/cards 的 id 全是 null，媒体/排期就按 nid 对不上。 */
    if (rowid !== undefined && columns[0] && row[columns[0]] == null) {
      row[columns[0]] = rowid;
    }
    return row;
  }

  private walkTable(pageNo: number, columns: string[], out: SqlRow[], seen: Set<number>): void {
    if (seen.has(pageNo)) throw new Error('sqlite: b-tree 成环');
    seen.add(pageNo);
    const base = this.pageBase(pageNo);
    const h = this.headerOffset(pageNo);
    const type = this.bytes[base + h];
    const count = u16(this.bytes, base + h + 3);
    /* leaf 的 cell 指针紧跟在 8 字节页头后；interior 多 4 字节最右子页 */
    const ptrStart = base + h + (type === 13 || type === 10 ? 8 : 12);

    if (type === 13) {
      for (let i = 0; i < count; i++) {
        const cell = base + u16(this.bytes, ptrStart + i * 2);
        const plen = readVarint(this.bytes, cell);
        const rowid = readVarint(this.bytes, cell + plen.length);
        const payload = this.readPayload(pageNo, cell + plen.length + rowid.length, plen.value, true);
        out.push(this.decodeRecord(payload, columns, rowid.value));
      }
      return;
    }
    if (type === 5) {
      for (let i = 0; i < count; i++) {
        const cell = base + u16(this.bytes, ptrStart + i * 2);
        const child = u32(this.bytes, cell);
        this.walkTable(child, columns, out, seen);
      }
      const right = u32(this.bytes, base + h + 8);
      this.walkTable(right, columns, out, seen);
      return;
    }
    throw new Error(`sqlite: 表 b-tree 页型异常 ${type}（page ${pageNo}）`);
  }

  private walkIndex(pageNo: number, columns: string[], out: SqlRow[], seen: Set<number>): void {
    if (seen.has(pageNo)) throw new Error('sqlite: b-tree 成环');
    seen.add(pageNo);
    const base = this.pageBase(pageNo);
    const h = this.headerOffset(pageNo);
    const type = this.bytes[base + h];
    const count = u16(this.bytes, base + h + 3);
    const ptrStart = base + h + (type === 13 || type === 10 ? 8 : 12);

    if (type === 10) {
      for (let i = 0; i < count; i++) {
        const cell = base + u16(this.bytes, ptrStart + i * 2);
        const plen = readVarint(this.bytes, cell);
        const payload = this.readPayload(pageNo, cell + plen.length, plen.value, false);
        out.push(this.decodeRecord(payload, columns));
      }
      return;
    }
    if (type === 2) {
      for (let i = 0; i < count; i++) {
        const cell = base + u16(this.bytes, ptrStart + i * 2);
        const child = u32(this.bytes, cell);
        this.walkIndex(child, columns, out, seen);
      }
      const right = u32(this.bytes, base + h + 8);
      this.walkIndex(right, columns, out, seen);
      return;
    }
    throw new Error(`sqlite: 索引 b-tree 页型异常 ${type}（page ${pageNo}）`);
  }

  private readMaster(): MasterRow[] {
    if (this.masterCache) return this.masterCache;
    const rows: SqlRow[] = [];
    this.walkTable(1, MASTER_COLUMNS, rows, new Set());
    const out: MasterRow[] = [];
    for (const r of rows) {
      const type = String(r.type ?? '');
      const name = String(r.name ?? '');
      const rootPage = Number(r.rootpage ?? 0);
      const sql = r.sql == null ? null : String(r.sql);
      if (type === 'table' && name && rootPage > 0) out.push({ type, name, rootPage, sql });
    }
    this.masterCache = out;
    return out;
  }

  table(name: string): SqliteTable | null {
    const entry = this.readMaster().find((t) => t.name === name);
    if (!entry) return null;
    const columns = parseColumns(entry.sql);
    if (!columns.length) throw new Error(`sqlite: 读不出表结构 ${name}`);
    const pageType = this.pageType(entry.rootPage);
    const withoutRowid = /WITHOUT\s+ROWID/i.test(entry.sql ?? '');
    const rows: SqlRow[] = [];
    if (pageType === 10 || pageType === 2 || withoutRowid) {
      this.walkIndex(entry.rootPage, columns, rows, new Set());
    } else {
      this.walkTable(entry.rootPage, columns, rows, new Set());
    }
    return { name, columns, rows, rootPage: entry.rootPage, withoutRowid };
  }

  listTables(): string[] {
    return this.readMaster().map((t) => t.name);
  }
}

/* ---------------- 对外入口 ---------------- */

export function readSqliteTable(bytes: Uint8Array, name: string): SqlRow[] {
  return new SqliteReader(bytes).table(name)?.rows ?? [];
}

export function readSqliteTables(bytes: Uint8Array, names: readonly string[]): Record<string, SqlRow[]> {
  const db = new SqliteReader(bytes);
  const out: Record<string, SqlRow[]> = {};
  for (const name of names) out[name] = db.table(name)?.rows ?? [];
  return out;
}

export function listSqliteTables(bytes: Uint8Array): string[] {
  return new SqliteReader(bytes).listTables();
}
