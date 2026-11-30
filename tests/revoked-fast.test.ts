import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  REVOKED_URLS,
  _resetRevokedForTests,
  _setRevokedHttpForTests,
  checkRevoked,
  revokedCheckedAt,
} from '../src/data/revoked';
import { BUILTIN_REVOKED_UPDATED_AT } from '../src/data/revoked-builtin';

/* 2026-12-01：先回者胜。GitHub raw 真机上拖满 15s，码云 0.7s 就回。
 * 只采信验签通过、且不早于内置名单版本的那一份——旧名单继续等下一源。 */

const keyPem = readFileSync('scripts/keys/private.pem', 'utf8');
const b64url = (buf: Buffer): string =>
  Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function derToP1363(der: Buffer): Buffer {
  let at = 2;
  const readInt = (): Buffer => {
    const len = der[at + 1];
    const val = der.subarray(at + 2, at + 2 + len);
    at += 2 + len;
    const out = Buffer.alloc(32);
    let start = 0;
    while (start < val.length && val[start] === 0) start += 1;
    val.copy(out, 32 - (val.length - start), start);
    return out;
  };
  return Buffer.concat([readInt(), readInt()]);
}

function signedList(updatedAt = BUILTIN_REVOKED_UPDATED_AT + 10_000): string {
  const text = ['bzr-revoked', '1', String(updatedAt), '', ''].join('\n');
  const sig = createSign('sha256').update(text).sign({ key: keyPem, dsaEncoding: 'der' });
  return JSON.stringify({ v: 1, updatedAt, ids: [], hashes: [], sig: b64url(derToP1363(sig)) });
}

const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;

beforeEach(() => {
  _resetRevokedForTests();
});

describe('停用名单：先回者胜', () => {
  it('一份有效名单先回就立即判定，不等其余源', async () => {
    let slowResolved = false;
    _setRevokedHttpForTests(async (url) => {
      if (url.includes('raw.githubusercontent.com')) {
        await new Promise<void>(() => {});
        slowResolved = true;
        return { error: 'source' };
      }
      return signedList();
    });
    expect(await checkRevoked('BZP2.e30.c2ln', 300)).toBe('clear');
    expect(revokedCheckedAt()).toBeGreaterThan(0);
    expect(slowResolved).toBe(false);
  });

  it('先回的旧名单不采信，继续等有效名单', async () => {
    _setRevokedHttpForTests(async (url) => {
      await new Promise((r) => setTimeout(r, url.includes('gitee') ? 40 : 5));
      return url.includes('gitee')
        ? signedList(BUILTIN_REVOKED_UPDATED_AT - 1000)
        : signedList();
    });
    expect(await checkRevoked('BZP2.e30.c2ln', 300)).toBe('clear');
    expect(revokedCheckedAt()).toBeGreaterThan(0);
  });

  it('先回的假签名不采信，继续等有效名单', async () => {
    _setRevokedHttpForTests(async (url) => {
      await new Promise((r) => setTimeout(r, url.includes('gitee') ? 40 : 5));
      return url.includes('gitee')
        ? '{"v":1,"updatedAt":9999999999999,"ids":[],"hashes":[],"sig":"bogus"}'
        : signedList();
    });
    expect(await checkRevoked('BZP2.e30.c2ln', 300)).toBe('clear');
    expect(revokedCheckedAt()).toBeGreaterThan(0);
  });

  it('三条都是旧名单时返回 unknown，不放行', async () => {
    _setRevokedHttpForTests(async (url) => {
      await new Promise((r) => setTimeout(r, url.includes('gitee') ? 40 : 5));
      return signedList(BUILTIN_REVOKED_UPDATED_AT - 1000);
    });
    expect(await checkRevoked('BZP2.e30.c2ln', 300)).toBe('unknown');
    expect(revokedCheckedAt()).toBe(0);
  });

  it('三条源仍全部发出', async () => {
    const calls: string[] = [];
    _setRevokedHttpForTests(async (url) => {
      calls.push(url);
      await new Promise((r) => setTimeout(r, 5));
      return signedList();
    });
    await checkRevoked('BZP2.e30.c2ln', 300);
    expect(calls.map((u) => u.split('?')[0]).sort()).toEqual([...REVOKED_URLS].sort());
  });
});
