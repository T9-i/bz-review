#!/usr/bin/env node
/* 薄壳：实现在 skills 仓的 _shared/scripts/lint-obsidian.mjs（唯一源）。
 * 定位方式：从当前目录向上找 skills/_shared/scripts，兼容主仓与 worktrees/ 下的副本；
 * 也可用 BZ_SHARED 直接指定。不要在这里加逻辑——改行为去改 _shared 里那份。 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'lint-obsidian.mjs';

function findShared(start) {
  let dir = start;
  for (let i = 0; i < 8; i += 1) {
    const p = path.join(dir, 'skills', '_shared', 'scripts');
    if (fs.existsSync(p)) return p;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

const SHARED = process.env.BZ_SHARED || findShared(HERE);
const target = SHARED ? path.join(SHARED, NAME) : null;
if (!target || !fs.existsSync(target)) {
  console.error(`找不到共享脚本 ${NAME}（当前查找结果：${SHARED || '无'}）；设 BZ_SHARED 指到 skills/_shared/scripts`);
  process.exit(1);
}
const r = spawnSync(process.execPath, [target, '--repo', path.resolve(HERE, '..')], { stdio: 'inherit' });
if (r.error) {
  console.error(r.error.message);
  process.exit(1);
}
process.exit(r.status ?? 1);
