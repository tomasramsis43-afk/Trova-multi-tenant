import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { CryptoBox } from '../src/common/crypto-box.js';
import { base32Decode, base32Encode, totpAt, verifyTotp } from '../src/auth/totp.js';

describe('TOTP (RFC 6238)', () => {
  // RFC 6238 appendix B, SHA-1 key "12345678901234567890"; 8-digit codes truncated to 6.
  const secret = base32Encode(Buffer.from('12345678901234567890'));

  it('matches the RFC test vectors', () => {
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpAt(secret, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(secret, Math.floor(1234567890 / 30))).toBe('005924');
  });

  it('accepts one step of clock drift and no more', () => {
    const t = 1_700_000_000_000;
    const step = Math.floor(t / 30_000);
    expect(verifyTotp(secret, totpAt(secret, step), t)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, step - 1), t)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step + 1), t)).toBe(step + 1);
    expect(verifyTotp(secret, totpAt(secret, step - 2), t)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', t)).toBeNull();
  });

  it('base32 round-trips', () => {
    const b = randomBytes(20);
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
  });
});

describe('CryptoBox', () => {
  const box = new CryptoBox(randomBytes(32).toString('base64'));

  it('round-trips and never repeats a ciphertext', () => {
    const a = box.encrypt('JBSWY3DPEHPK3PXP');
    const b = box.encrypt('JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(b);
    expect(box.decrypt(a)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('detects tampering', () => {
    const c = box.encrypt('secret').split('.');
    c[3] = Buffer.from('xxxxxx').toString('base64url');
    expect(() => box.decrypt(c.join('.'))).toThrow();
  });

  it('refuses a short key', () => {
    expect(() => new CryptoBox(randomBytes(16).toString('base64'))).toThrow();
  });
});
