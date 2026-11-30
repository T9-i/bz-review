/**
 * 授权「注销」能力（2026-12-01，与 bill / Reader 对齐）。
 *
 * 换码 / 退货 / 转手都要先把旧码拿掉。之前只能去手改 data.json，改错就留下
 * 半套状态（码在、state 空；或反过来）。这里一次清干净：state、缓存码、
 * 停用标记；返回清之前有没有码，让调用方区分「真降级」与「本来就是基础版」。
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearLicense,
  currentLicenseCode,
  getLicenseState,
  isPaid,
  licenseRevoked,
  setLicenseState,
} from '../src/data/entitlement';
import { clearRevoked, markRevoked, revokedCode } from '../src/data/revoked';

afterEach(() => {
  clearLicense();
  clearRevoked();
});

describe('授权 · 注销', () => {
  it('没码时清不动：返回 false，不写任何状态', () => {
    setLicenseState({ paid: false, checkedAt: 0 }, '');
    expect(clearLicense()).toBe(false);
  });

  it('内存还没码时不动停用标记——调方拿到 false 就不落盘，清了标记会让重启复活', () => {
    const code = 'BZP2.pending-code.sig';
    markRevoked(code, Date.now());
    setLicenseState({ paid: false, checkedAt: 0 }, '');
    expect(clearLicense()).toBe(false);
    /* data.json 里可能还有这枚码，调用方拿到 false 就不落盘；重启后码灌回内存，
       那时标记必须还在，否则一枚已封的码会白用一次。 */
    expect(revokedCode()).toBe(code);
  });

  it('有码时一次清干净：state、缓存码、停用标记', () => {
    const code = 'BZP2.some-code.sig';
    markRevoked(code, Date.now());
    setLicenseState({ paid: true, name: '包仔', licenseId: 'BZR-1', checkedAt: Date.now() }, code);
    expect(isPaid()).toBe(false); // 停用就已经降级，但码还在
    expect(currentLicenseCode()).toBe(code);
    expect(licenseRevoked()).toBe(true);

    expect(clearLicense()).toBe(true);

    expect(currentLicenseCode()).toBe('');
    expect(getLicenseState().paid).toBe(false);
    expect(getLicenseState().name).toBeUndefined();
    expect(licenseRevoked()).toBe(false);
  });

  it('注销后把同一枚码贴回来，不该在联网前被旧停用标记拦下', () => {
    const code = 'BZP2.some-code.sig';
    markRevoked(code, Date.now());
    setLicenseState({ paid: true, checkedAt: Date.now() }, code);
    clearLicense();
    /* 新码的本地 state 还没联网验过；此时旧标记若还在就误判停用 */
    setLicenseState({ paid: true, checkedAt: Date.now() }, code);
    expect(licenseRevoked()).toBe(false);
  });
});
