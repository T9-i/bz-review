import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signCode } from './helpers/sign';
import {
  REVOKED_STATE_KEY,
  _resetRevokedForTests,
  builtinRevokedHit,
  revokedSeenAt,
} from '../src/data/revoked';
import {
  BUILTIN_REVOKED_IDS,
  BUILTIN_REVOKED_UPDATED_AT,
} from '../src/data/revoked-builtin';
import { _resetClockForTests } from '../src/data/trusted-clock';
import { isPaid, licenseTierText, setLicenseState } from '../src/data/entitlement';

/* ============================================================
 * 内置名单（tests/revoked-builtin.test.ts）
 *
 * 这一层解决的是「拉不到名单就放行」：
 *   · 断网启动，包里的常量照样命中；
 *   · 清 localStorage 没用，常量在代码里；
 *   · 对 bz-reader 的赞助人码也生效（生成时合并对端名单）。
 * 解封靠 updatedAt 闸门——设备见过不早于它的线上名单后即让位。
 *
 * 第一组是**发布守卫**：改了 docs/revoked.json 却忘了跑
 * `npm run gen:revoked`，这里必须红。
 * ============================================================ */

const here = dirname(fileURLToPath(import.meta.url));
const listPath = join(here, '..', 'docs', 'revoked.json');

function issue(payload: object, prefix = 'BZP2'): string {
  return signCode(payload, prefix);
}

class MemoryStorage {
  private m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v));
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
  clear(): void {
    this.m.clear();
  }
}

const g = globalThis as unknown as Record<string, unknown>;
let storage: MemoryStorage;

beforeAll(() => {
  storage = new MemoryStorage();
  g.window = globalThis;
  g.localStorage = storage;
});

afterAll(() => {
  delete g.localStorage;
});

beforeEach(() => {
  storage.clear();
  _resetRevokedForTests();
  _resetClockForTests();
  setLicenseState({ paid: false, checkedAt: 0 }, '');
});

describe('发布守卫：内置名单必须与 docs/revoked.json 同步', () => {
  it('版本号不低于本仓名单（改了名单忘了跑 gen:revoked 就在这里红）', () => {
    const doc = JSON.parse(readFileSync(listPath, 'utf8')) as { updatedAt: number };
    expect(BUILTIN_REVOKED_UPDATED_AT).toBeGreaterThanOrEqual(doc.updatedAt);
  });

  it('本仓名单里的码号一个都不能漏', () => {
    const doc = JSON.parse(readFileSync(listPath, 'utf8')) as { ids: string[] };
    for (const id of doc.ids) {
      expect(BUILTIN_REVOKED_IDS).toContain(id.trim().toUpperCase());
    }
  });

  it('合并了 bz-reader 的赞助人码（跨插件漏封的兜底）', () => {
    /* 这枚码 2026-11-27 在 Reader 判死，Review 名单 2026-11-28 才补上；
       生成期合并对端名单，保证下个版本内置里一定有它。 */
    expect(BUILTIN_REVOKED_IDS).toContain('BZR-AF-2026-0383');
  });
});

describe('内置命中与解封闸门', () => {
  const targetId = BUILTIN_REVOKED_IDS[0] ?? '';
  const CODE = targetId ? issue({ v: 2, id: targetId, plan: 'lifetime' }) : '';

  it('设备没见过线上名单时，内置名单命中', () => {
    expect(revokedSeenAt()).toBe(0);
    expect(builtinRevokedHit(CODE)).toBe(true);
  });

  it('设备见过更新的线上名单后，内置名单让位（解封能恢复）', () => {
    storage.setItem(
      REVOKED_STATE_KEY,
      JSON.stringify({ code: '', at: BUILTIN_REVOKED_UPDATED_AT, checkedAt: 1, deadAt: 0 }),
    );
    _resetRevokedForTests();
    expect(builtinRevokedHit(CODE)).toBe(false);
  });

  it('内置命中 → isPaid 为 false，状态行说停用', () => {
    setLicenseState(
      { paid: true, licenseId: targetId, exp: 0, checkedAt: Date.now() },
      CODE,
    );
    expect(isPaid()).toBe(false);
    expect(licenseTierText()).toContain('停用');
  });
});
