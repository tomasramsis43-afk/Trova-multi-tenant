import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { mailHtml } from '../src/mail/layout.js';
import { ResendMailer } from '../src/mail/mailer.js';
import { invitationMail, resetMail, verificationMail } from '../src/mail/texts.js';

const ORIGIN = 'https://app.example.com';
const LINK = `${ORIGIN}/verify-email?token=abc_123`;
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

describe('mail layout', () => {
  it.each([
    ['ar', 'rtl', 'Trova، نظام إدارة الشركات في السعودية ومصر'],
    ['en', 'ltr', 'Trova, business management for Saudi Arabia and Egypt'],
  ] as const)('sets language, direction and footer (%s)', (locale, dir, footer) => {
    const mail = verificationMail(locale, ORIGIN, LINK);
    expect(mail.html).toContain(`<html lang="${locale}" dir="${dir}">`);
    expect(mail.html).toContain(footer);
    expect(mail.html).toContain(`src="${ORIGIN}/email/logo.png"`);
    // The button, then the same link written out.
    expect(hrefs(mail.html)).toEqual([LINK, LINK]);
    expect(mail.html).toContain(`>${LINK}</a>`);
    expect(mail.text).toContain(LINK);
  });

  it('uses Arabic when the account chose no language, with the same validity periods', () => {
    for (const [mail, period] of [
      [verificationMail(undefined, ORIGIN, LINK), '24 ساعة'],
      [resetMail(undefined, ORIGIN, LINK), '30 دقيقة'],
      [invitationMail(undefined, ORIGIN, 'شركة', LINK), '7 أيام'],
    ] as const) {
      expect(mail.html).toContain('lang="ar"');
      expect(mail.html).toContain(period);
      expect(mail.text).toContain(period);
    }
  });

  it('escapes a hostile company name', () => {
    const name = `"><img src=x onerror=alert(1)><a href='https://evil.example'>& Co</a>`;
    const mail = invitationMail('en', ORIGIN, name, LINK);
    expect(mail.html).not.toContain('<img src=x');
    expect(mail.html).not.toContain("<a href='");
    expect(mail.html).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
    expect(mail.html).toContain('&#39;https://evil.example&#39;&gt;&amp; Co&lt;/a&gt;');
    expect(mail.html.match(/<img /g)).toHaveLength(1);
    expect(hrefs(mail.html)).toEqual([LINK, LINK]);
  });

  it('escapes every field and links only http(s)', () => {
    const base = { locale: 'en' as const, origin: ORIGIN };
    const html = mailHtml({
      ...base,
      heading: '<h>',
      body: '<b>\nsecond',
      closing: '<c>',
      button: { label: '<l>', url: `${ORIGIN}/a?x="><script>` },
    });
    for (const tag of ['<h>', '<b>', '<c>', '<l>', '<script>']) expect(html).not.toContain(tag);
    expect(html).toContain('&lt;b&gt;<br>second');
    for (const url of ['javascript:alert(1)', 'data:text/html,x', '//evil.example']) {
      const out = mailHtml({ ...base, heading: 'h', closing: 'c', button: { label: 'l', url } });
      expect(hrefs(out)).toEqual([]);
      expect(out).not.toContain(url);
    }
  });
});

describe('ResendMailer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends html beside the plain text, and only when there is one', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetch);
    const env = loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgresql://x:x@127.0.0.1:1/none' });
    const mailer = new ResendMailer(env);
    const message = { to: 'someone@example.com', subject: 's', text: 't' };
    await mailer.send({ ...message, html: '<p>t</p>' });
    await mailer.send(message);
    const [first, second] = fetch.mock.calls.map((c) => JSON.parse(c[1].body));
    expect(first).toMatchObject({ text: 't', html: '<p>t</p>' });
    expect(second).not.toHaveProperty('html');
  });
});
