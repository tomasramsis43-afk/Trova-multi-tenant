import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { scrubBreadcrumb, scrubEvent, scrubSpan } from '../src/common/sentry-scrub.js';
import { shouldReport } from '../src/common/sentry.filter.js';

describe('sentry scrubbing', () => {
  it('removes bodies, cookies, headers, query strings and the user from events', () => {
    const event = scrubEvent({
      type: undefined,
      message: 'mail to ali@example.com failed at /reset?token=abc',
      user: { email: 'ali@example.com' },
      request: {
        url: 'https://x.test/v1/auth/reset?token=abc#t=1',
        query_string: 'token=abc',
        data: { password: 'p' },
        cookies: { sid: '1' },
        headers: { authorization: 'Bearer z' },
      },
      exception: { values: [{ type: 'Error', value: 'dup key sara@corp.sa' }] },
    });
    expect(event.request).toEqual({ url: 'https://x.test/v1/auth/reset' });
    expect(event.user).toBeUndefined();
    expect(JSON.stringify(event)).not.toMatch(/abc|example\.com|corp\.sa|Bearer/);
  });

  it('strips breadcrumb URLs and drops console and UI breadcrumbs', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'x' })).toBeNull();
    expect(scrubBreadcrumb({ category: 'ui.click', message: 'x' })).toBeNull();
    const crumb = scrubBreadcrumb({
      category: 'fetch',
      data: { url: '/v1/a?token=abc', body: 'secret', status_code: 500 },
    });
    expect(crumb?.data).toEqual({ url: '/v1/a', status_code: 500 });
  });

  it('strips query strings and headers from spans', () => {
    const span = scrubSpan({
      name: 'GET /v1/a?token=abc',
      attributes: {
        'url.full': 'http://x/v1/a?token=abc',
        'url.query': 'token=abc',
        'http.request.header.cookie': 'sid=1',
        'http.response.status_code': 200,
      },
    });
    expect(span).toEqual({
      name: 'GET /v1/a',
      attributes: { 'url.full': 'http://x/v1/a', 'http.response.status_code': 200 },
    });
  });
});

describe('which errors are reported', () => {
  it('reports 5xx and unhandled errors only', () => {
    expect(shouldReport(new Error('boom'))).toBe(true);
    expect(shouldReport(new InternalServerErrorException())).toBe(true);
    expect(shouldReport(new BadRequestException())).toBe(false);
    expect(shouldReport(Object.assign(new Error('too large'), { statusCode: 413 }))).toBe(false);
  });
});
