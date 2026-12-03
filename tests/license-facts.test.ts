import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  activateLicense,
  licenseFacts,
  licenseRevoked,
  licenseTierText,
  refreshLicense,
  setLicenseFailHistory,
  setLicenseFactsHook,
  setLicenseState,
} from '../src/data/entitlement';
import { t } from '../src/i18n';
import {
  _resetRevokedForTests,
  _setRevokedHttpForTests,
  clearRevoked,
  markRevoked,
  revokedDeadAt,
} from '../src/data/revoked';
import { signCode, signText } from './helpers/sign';

/* ============================================================
 * 授权事实（tests/license-facts.test.ts）
 *
 * 这几样是给 bz 的探针读的，写错了看板会直接歪，所以要钉住：
 *   1. 「没核对过」不能写成「核对过没事」（false 与缺省是两回事）；
 *   2. 「现在是基础版」要分得出没买 / 到期 / 被封 / 码坏了；
 *   3. 激活失败只记分类，**绝不记码原文**；
 *   4. 激活成功要把失败历史清掉，别让一次手滑挂一辈子。
 * ============================================================ */

const ID = 'REV-2026-0001';

/* 签发走 tests/helpers/sign：临时密钥在内存生成并注入验签器，干净克隆也能跑
   （旧写法读 .gitignore 里的 scripts/keys/private.pem，没密钥时直接抛）。 */
function issue(payload: object): string {
  return signCode(payload);
}

function signed(ids: string[], updatedAt = 1_800_000_000_000): string {
  const text = [
    'bzr-revoked',
    '1',
    String(updatedAt),
    ids.map((x) => x.trim().toUpperCase()).sort().join(','),
    '',
  ].join('\n');
  return JSON.stringify({ v: 1, updatedAt, ids, hashes: [], sig: signText(text) });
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
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
  get length(): number {
    return this.m.size;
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

beforeEach(async () => {
  storage.clear();
  _resetRevokedForTests();
  clearRevoked();
  setLicenseFailHistory(undefined, 0);
  setLicenseFactsHook(null);
  await refreshLicense('');
});

describe('licenseFacts · 档位成因', () => {
  it('没码 → none，且不带 revoked 键', () => {
    const f = licenseFacts();
    expect(f.tierReason).toBe('none');
    expect('revoked' in f).toBe(false);
  });

  it('有码、名单核对过、没有它 → ok + revoked=false', async () => {
    const code = issue({ v: 2, id: ID, plan: 'lifetime' });
    await refreshLicense(code);
    /* 名单里是别的号，不是这一枚 */
    _setRevokedHttpForTests(async () => signed(['REV-2026-0099']));
    // 走一次真核对：只有核对成功过，false 才代表「查了没事」
    const { checkRevoked } = await import('../src/data/revoked');
    await checkRevoked(code, 1);
    const f = licenseFacts();
    expect(f.tierReason).toBe('ok');
    expect(f.revoked).toBe(false);
  });

  it('从没核对过 → 不带 revoked 键（不能拿 false 冒充「查了没事」）', async () => {
    const code = issue({ v: 2, id: ID, plan: 'lifetime' });
    await refreshLicense(code);
    const f = licenseFacts();
    expect(f.tierReason).toBe('ok');
    expect('revoked' in f).toBe(false);
  });

  it('命中停用 → revoked=true + 判死时刻 + tierReason=revoked', async () => {
    const code = issue({ v: 2, id: ID, plan: 'lifetime' });
    await refreshLicense(code);
    markRevoked(code, 1_800_000_000_000);
    const f = licenseFacts();
    expect(f.revoked).toBe(true);
    expect(f.tierReason).toBe('revoked');
    expect(f.revokedAt).toBe(revokedDeadAt());
    expect(f.revokedAt).toBeGreaterThan(0);
  });

  it('过期码 → expired（不是 revoked，也不是 invalid）', async () => {
    const code = issue({ v: 2, id: ID, plan: 'lifetime', exp: Date.now() - 86_400_000 });
    await refreshLicense(code);
    expect(licenseFacts().tierReason).toBe('expired');
  });

  it('试用到期后重验失败：状态行仍报试用到期，不退回基础版', async () => {
    const exp = Date.now() - 86_400_000;
    const code = issue({ v: 2, id: ID, plan: 'trial', exp });
    setLicenseState(
      {
        paid: true,
        trial: true,
        licenseId: ID,
        patron: false,
        plan: 'trial',
        exp,
        checkedAt: Date.now(),
      },
      code,
    );
    await refreshLicense(code);
    expect(licenseTierText()).toBe(
      t('tier.trialExpired', { date: new Date(exp).toLocaleDateString() }),
    );
  });

  it('重验失败后仍报停用：不因 paid=false 丢掉封禁状态', async () => {
    const exp = Date.now() - 86_400_000;
    const code = issue({ v: 2, id: ID, plan: 'lifetime', exp });
    setLicenseState(
      { paid: true, licenseId: ID, patron: false, exp, checkedAt: Date.now() },
      code,
    );
    markRevoked(code, 1);
    await refreshLicense(code);
    expect(licenseRevoked()).toBe(true);
    expect(licenseFacts().tierReason).toBe('revoked');
  });

  it('解不开的码 → invalid', async () => {
    await refreshLicense('BZP2.bm90LWEtY29kZQ.c2ln');
    expect(licenseFacts().tierReason).toBe('invalid');
  });

  it('判死时刻只认第一次：同一枚码再判一次不刷新', async () => {
    const code = issue({ v: 2, id: ID, plan: 'lifetime' });
    await refreshLicense(code);
    markRevoked(code, 1_800_000_000_000);
    const first = revokedDeadAt();
    markRevoked(code, 1_900_000_000_000);
    expect(revokedDeadAt()).toBe(first);
  });
});

describe('licenseFacts · 激活失败', () => {
  it('格式不对 → format，并记下时刻', async () => {
    const res = await activateLicense('这不是一个码');
    expect(res.ok).toBe(false);
    expect(res.fail).toBe('format');
    const f = licenseFacts();
    expect(f.activateFail).toBe('format');
    expect(f.activateFailAt).toBeGreaterThan(0);
  });

  it('拉不到名单 → offline（不是「码无效」）', async () => {
    _setRevokedHttpForTests(async () => null);
    const res = await activateLicense(issue({ v: 2, id: 'REV-2026-0099', plan: 'lifetime' }));
    expect(res.ok).toBe(false);
    expect(res.fail).toBe('offline');
    expect(licenseFacts().activateFail).toBe('offline');
  });

  it('命中停用 → revoked', async () => {
    _setRevokedHttpForTests(async () => signed([ID]));
    const res = await activateLicense(issue({ v: 2, id: ID, plan: 'lifetime' }));
    expect(res.ok).toBe(false);
    expect(res.fail).toBe('revoked');
    expect(licenseFacts().activateFail).toBe('revoked');
  });

  it('激活成功一次 → 清掉失败历史', async () => {
    await activateLicense('垃圾');
    expect(licenseFacts().activateFail).toBe('format');

    _setRevokedHttpForTests(async () => signed([]));
    const ok = await activateLicense(issue({ v: 2, id: 'REV-2026-0099', plan: 'lifetime' }));
    expect(ok.ok).toBe(true);
    const f = licenseFacts();
    expect('activateFail' in f).toBe(false);
    expect('activateFailAt' in f).toBe(false);
  });

  it('失败历史能重启后灌回来（不然重启一次就看不出来了）', async () => {
    setLicenseFailHistory('offline', 1_800_000_000_000);
    const f = licenseFacts();
    expect(f.activateFail).toBe('offline');
    expect(f.activateFailAt).toBe(1_800_000_000_000);
  });

  it('失败历史里不带码原文（只可能是那五个枚举值）', async () => {
    await activateLicense('BZP2.eyJ2IjoyfQ.c2ln');
    const json = JSON.stringify(licenseFacts());
    expect(json).not.toContain('BZP2.');
    expect(json).not.toContain('eyJ2IjoyfQ');
  });

  it('状态一变就通知落盘（main.ts 靠这条把事实写进 data.json）', async () => {
    let calls = 0;
    setLicenseFactsHook(() => {
      calls += 1;
    });
    await activateLicense('垃圾');
    expect(calls).toBeGreaterThan(0);
  });
});
