/* ============================================================
 * bz · zstd 解压（review/apkg-zstd.ts，2026-12-03）
 *
 * 新版 Anki 整包（包内 meta 版本 3）把三样东西压成 zstd：
 *   · collection.anki21b —— 整个 SQLite 库；
 *   · media —— protobuf 媒体清单；
 *   · 每个媒体文件本身。
 *
 * 手机端没有 Node 原生模块，桌面端不同 Electron 版本带的 zlib 也不齐，
 * 所以用纯 JS 的 fzstd：两端同一套代码，不探环境。
 * ============================================================ */
import { decompress } from 'fzstd';

/** 解一帧 zstd。解不开直接抛错，由调用方翻译成人话。 */
export function zstdDecompress(bytes: Uint8Array): Uint8Array {
  return decompress(bytes);
}
