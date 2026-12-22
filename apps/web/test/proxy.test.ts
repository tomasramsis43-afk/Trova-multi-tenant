// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '../proxy';

const run = (headers: Record<string, string>) =>
  proxy(new NextRequest('https://web.test/v1/auth/login', { headers }));
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

describe('proxy', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('sends the client address with the shared secret, replacing what the caller sent', () => {
    vi.stubEnv('PROXY_SHARED_SECRET', 'a-secret');
    const res = run({ 'x-real-ip': '203.0.113.7', 'x-trova-client-ip': '1.2.3.4' });
    expect(forwarded(res, 'x-trova-client-ip')).toBe('203.0.113.7');
    expect(forwarded(res, 'x-trova-proxy-secret')).toBe('a-secret');
  });

  it('strips the headers when no secret is configured', () => {
    vi.stubEnv('PROXY_SHARED_SECRET', '');
    const res = run({ 'x-real-ip': '203.0.113.7', 'x-trova-proxy-secret': 'guess' });
    expect(forwarded(res, 'x-trova-client-ip')).toBeNull();
    expect(forwarded(res, 'x-trova-proxy-secret')).toBeNull();
  });
});
