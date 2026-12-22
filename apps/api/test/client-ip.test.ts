import { describe, expect, it } from 'vitest';
import { clientIp } from '../src/common/client-ip.js';

const SECRET = 's'.repeat(32);
const req = (headers: Record<string, string>) => ({
  ip: '10.0.0.9',
  header: (name: string) => headers[name],
});

describe('clientIp', () => {
  it('uses the address the web proxy reports when the secret matches', () => {
    const r = req({ 'x-trova-proxy-secret': SECRET, 'x-trova-client-ip': '203.0.113.7' });
    expect(clientIp(r, SECRET)).toBe('203.0.113.7');
  });

  it('ignores the header without the right secret', () => {
    const r = req({ 'x-trova-proxy-secret': 'x'.repeat(32), 'x-trova-client-ip': '203.0.113.7' });
    expect(clientIp(r, SECRET)).toBe('10.0.0.9');
    expect(clientIp(req({ 'x-trova-client-ip': '203.0.113.7' }), SECRET)).toBe('10.0.0.9');
  });

  it('ignores the header when no secret is configured', () => {
    const r = req({ 'x-trova-proxy-secret': '', 'x-trova-client-ip': '203.0.113.7' });
    expect(clientIp(r, undefined)).toBe('10.0.0.9');
  });

  it('rejects a value that is not an IP address', () => {
    const r = req({ 'x-trova-proxy-secret': SECRET, 'x-trova-client-ip': 'login:a@b.co' });
    expect(clientIp(r, SECRET)).toBe('10.0.0.9');
  });
});
