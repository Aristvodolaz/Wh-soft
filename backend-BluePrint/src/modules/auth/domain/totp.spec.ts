import { base32, matchTotpStep, totpCode } from './totp';

describe('TOTP (RFC 6238)', () => {
  const secret = Buffer.from('12345678901234567890');

  // Appendix B gives eight digits; six-digit codes are their last six.
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('matches the reference value at %i s', (seconds, code) => {
    expect(totpCode(secret, Math.floor(seconds / 30))).toBe(code);
    expect(matchTotpStep(secret, code, seconds * 1000)).toBe(Math.floor(seconds / 30));
  });

  it('accepts one step of clock difference and nothing further', () => {
    const now = 1_000_000 * 30_000;
    const at = (shift: number) => matchTotpStep(secret, totpCode(secret, 1_000_000 + shift), now);
    expect([-2, -1, 0, 1, 2].map(at)).toEqual([null, 999_999, 1_000_000, 1_000_001, null]);
    expect(matchTotpStep(secret, '12345', now)).toBeNull();
  });

  it('writes Base32 as authenticator apps read it (RFC 4648)', () => {
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });
});
