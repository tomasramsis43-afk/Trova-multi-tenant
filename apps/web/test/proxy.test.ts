// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, proxy } from '../proxy';

const run = (headers: Record<string, string>) =>
  proxy(new NextRequest('https://web.test/v1/auth/login', { headers }));
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

const open = (url: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(url, { headers }));

describe('proxy at /', () => {
  it('shows the home page without a session cookie, keeping the address', () => {
    const res = open('https://web.test/?from=ad', { cookie: 'trova_csrf=x' });
    expect(res.headers.get('x-middleware-rewrite')).toBe('https://web.test/welcome?from=ad');
    expect(res.headers.get('location')).toBeNull();
  });

  it('leaves the app in place with a session cookie', () => {
    const res = open('https://web.test/', { cookie: 'trova_session=abc' });
    expect(res.headers.get('x-middleware-rewrite')).toBeNull();
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it('matches only `/` and the API', () => {
    expect(config.matcher).toEqual(['/', '/v1/:path*']);
  });
});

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
