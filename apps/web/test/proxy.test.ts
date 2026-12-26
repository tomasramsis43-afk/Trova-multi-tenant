// @vitest-environment node
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, proxy } from '../proxy';
import { siteRewrites } from '../site-origin';

const run = (headers: Record<string, string>) =>
  proxy(new NextRequest('https://web.test/v1/auth/login', { headers }));
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

const open = (url: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(url, { headers }));

describe('proxy at /', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('shows the public site without a session cookie, and sends it no cookies', () => {
    vi.stubEnv('SITE_ORIGIN', 'https://site.test/');
    const res = open('https://web.test/?from=ad', { cookie: 'trova_csrf=x' });
    expect(res.headers.get('x-middleware-rewrite')).toBe('https://site.test/?from=ad');
    expect(res.headers.get('location')).toBeNull();
    expect(forwarded(res, 'cookie')).toBeNull();
    expect(res.headers.get('x-middleware-override-headers')).not.toContain('cookie');
  });

  it('opens the app, not the site, with a session cookie', () => {
    vi.stubEnv('SITE_ORIGIN', 'https://site.test');
    const res = open('https://web.test/', { cookie: 'trova_session=abc' });
    expect(res.headers.get('x-middleware-rewrite')).toBeNull();
  });

  it('shows the built-in home page when there is no site', () => {
    vi.stubEnv('SITE_ORIGIN', '');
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

describe('the site inside the app', () => {
  const app = join(__dirname, '../app');
  const own = readdirSync(app, { recursive: true, encoding: 'utf8' })
    .filter((f) => /(^|\/)(page|route)\.tsx?$/.test(f))
    .map(
      (f) =>
        '/' +
        dirname(f)
          .split('/')
          .filter((s) => s !== '.' && !s.startsWith('('))
          .join('/'),
    );
  const files = readdirSync(join(__dirname, '../public'), { recursive: true, encoding: 'utf8' });
  const taken = (path: string) =>
    /^\/(erp|hospital|training|water|iptv|terms|privacy)$/.test(path) ||
    /^\/(css|js|vendor|fonts|brand)(\/|$)/.test(path) ||
    /^\/assets\/((app|bg|hero|people|stage|video)(\/|$)|grain\.svg$)/.test(path) ||
    path === '/favicon.svg';

  it('takes no path a screen or a file of the app uses', () => {
    expect(own).toContain('/assets/categories');
    expect([...own, ...files.map((f) => `/${f}`)].filter(taken)).toEqual([]);
  });

  it('forwards to the site by path, and /register only with an activity', () => {
    const rules = siteRewrites('https://site.test');
    expect(rules).toContainEqual({
      source: '/assets/:dir(app|bg|hero|people|stage|video)/:path*',
      destination: 'https://site.test/assets/:dir/:path*',
    });
    expect(rules.find((r) => r.source === '/register')).toMatchObject({
      has: [{ type: 'query', key: 'activity' }],
    });
    expect(siteRewrites('')).toEqual([]);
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
