import { describe, expect, it } from 'vitest';
import { sentryOptions } from '../instrumentation.shared';

const { beforeSend, beforeBreadcrumb, beforeSendSpan } = sentryOptions;

describe('sentry scrubbing', () => {
  it('removes query strings, headers, the user and email addresses', () => {
    const event = beforeSend({
      type: undefined,
      user: { email: 'ali@example.com' },
      request: {
        url: 'https://x.test/reset?token=abc',
        headers: { Referer: 'https://x?token=abc' },
      },
      exception: { values: [{ value: 'bad ali@example.com at /reset?token=abc' }] },
    });
    expect(event.request).toEqual({ url: 'https://x.test/reset' });
    expect(event.user).toBeUndefined();
    expect(JSON.stringify(event)).not.toMatch(/abc|example\.com/);
  });

  it('cleans breadcrumbs and spans', () => {
    expect(beforeBreadcrumb({ category: 'ui.click', message: 'button[title="Ali"]' })).toBeNull();
    const nav = beforeBreadcrumb({
      category: 'navigation',
      data: { from: '/a?x=1', to: '/reset#token=abc' },
    });
    expect(nav?.data).toEqual({ from: '/a', to: '/reset' });
    const span = beforeSendSpan({ name: 'GET /a?token=abc', attributes: { 'url.query': 't=1' } });
    expect(span).toEqual({ name: 'GET /a', attributes: {} });
  });
});
