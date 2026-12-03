/* 生成 tests/fixtures/modern.apkg（Anki v3 整包，2026-12-03）
 *
 * v3 是 Anki 2.1.50+ 的默认导出格式，结构对照官方 rslib/src/import_export/package：
 *   meta                  PackageMetadata protobuf，version=3
 *   collection.anki21b    zstd 压缩的 schema18 SQLite
 *   media                 zstd 压缩的 MediaEntries protobuf
 *   0、1…                 每个媒体文件本身也 zstd 压缩，条目顺序与清单一致
 *
 * 内容全合成：schema18.anki2 是仓库里的测试库，媒体是一张 1×1 PNG。
 * 重跑：node scripts/make-modern-fixture.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/* ---- protobuf 手写（只写测试需要的三个字段） ---- */
const varint = (n) => {
  const out = [];
  while (n > 0x7f) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return Buffer.from(out);
};
const tag = (field, wire) => varint(field * 8 + wire);
const lenDelim = (field, bytes) => Buffer.concat([tag(field, 2), varint(bytes.length), bytes]);

const meta = Buffer.concat([tag(1, 0), varint(3)]);

const mediaEntry = Buffer.concat([
  lenDelim(1, Buffer.from('pic.jpg', 'utf8')),
  tag(2, 0), varint(png.length),
  lenDelim(3, createHash('sha1').update(png).digest()),
]);
const mediaManifest = lenDelim(1, mediaEntry);

/* ---- 最小 zip 写入（stored，不压缩；读取器两种方式都支持） ---- */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();
const crc32 = (buf) => {
  let crc = 0xffffffff;
  for (const byte of buf) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(0, 8); // method: stored
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

const collection = readFileSync(`${root}/tests/fixtures/schema18.anki2`);
const apkg = zip([
  ['meta', meta],
  ['collection.anki21b', zstdCompressSync(collection)],
  ['media', zstdCompressSync(mediaManifest)],
  ['0', zstdCompressSync(png)],
]);

writeFileSync(`${root}/tests/fixtures/modern.apkg`, apkg);
console.log(`modern.apkg ${apkg.length} bytes`);
