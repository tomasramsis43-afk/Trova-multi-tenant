import { createHash } from 'node:crypto';
import { Controller, Get, Inject, Logger, Req, Res } from '@nestjs/common';
import type { CookieOptions, Response } from 'express';
import { z } from 'zod';
import { clientIp } from '../common/client-ip.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { newToken, safeEqual } from '../common/tokens.js';
import { ENV, type Env } from '../config/env.js';
import { AuthService } from './auth.service.js';
import type { AuthedRequest } from './auth.types.js';
import { setSessionCookies } from './cookies.js';
import { GoogleClient, GoogleError } from './google.client.js';
import { isReservedEmail } from './staff.js';

export const GOOGLE_COOKIE = 'trova_google';
const COOKIE_PATH = '/v1/auth/google';
const TEN_MIN = 10 * 60 * 1000;
const FIFTEEN_MIN = 15 * 60 * 1000;

/** What `start` remembers for `callback`, in the browser that started. */
const Flow = z.strictObject({
  state: z.string().min(20).max(100),
  nonce: z.string().min(20).max(100),
  verifier: z.string().min(43).max(128),
  next: z.string().max(500),
  locale: z.enum(['ar', 'en']),
});

/** A path on the web app and nothing else, to go to after sign-in; otherwise `/`. */
export function safeNextPath(next: unknown, webOrigin: string): string {
  if (typeof next !== 'string' || next.length > 500) return '/';
  // eslint-disable-next-line no-control-regex
  if (!next.startsWith('/') || next.startsWith('//') || /[\\\u0000-\u001f\u007f-\u009f]/.test(next))
    return '/';
  const url = new URL(next, webOrigin);
  if (url.origin !== new URL(webOrigin).origin) return '/';
  // Dot segments are resolved by now, so look at the result.
  if (url.pathname.startsWith('//') || /^\/v1(\/|$)/i.test(url.pathname)) return '/';
  const path = `${url.pathname}${url.search}${url.hash}`;
  // Encoding can lengthen it, and it has to fit the cookie.
  return path.length > 500 ? '/' : path;
}

type Failure = 'off' | 'cancelled' | 'failed' | 'use_password' | 'refused';

@Controller('auth')
export class GoogleController {
  private readonly log = new Logger('Google');
  private readonly origin: string;

  constructor(
    private readonly google: GoogleClient,
    private readonly auth: AuthService,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.origin = env.WEB_ORIGIN.replace(/\/+$/, '');
  }

  @Get('providers')
  providers(): { google: boolean } {
    return { google: this.google.enabled };
  }

  /** Sends the browser to Google, remembering in a cookie what the way back must match. */
  @Get('google/start')
  start(@Req() req: AuthedRequest, @Res() res: Response): void {
    this.noStore(res);
    // A browser is here, not a script: a refusal is a page, not JSON.
    if (!this.allowed('google-start', req)) return this.fail(res, 'failed');
    if (!this.google.enabled) return this.fail(res, 'off');
    const flow: z.infer<typeof Flow> = {
      state: newToken(),
      nonce: newToken(),
      verifier: newToken(),
      next: safeNextPath(req.query.next, this.origin),
      locale: req.query.locale === 'en' ? 'en' : 'ar',
    };
    res.cookie(GOOGLE_COOKIE, JSON.stringify(flow), { ...this.cookie(), maxAge: TEN_MIN });
    res.redirect(
      302,
      this.google.authorizeUrl({
        redirectUri: this.redirectUri(),
        state: flow.state,
        nonce: flow.nonce,
        challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
      }),
    );
  }

  @Get('google/callback')
  async callback(@Req() req: AuthedRequest, @Res() res: Response): Promise<void> {
    this.noStore(res);
    // Good for one answer only.
    res.clearCookie(GOOGLE_COOKIE, this.cookie());
    try {
      if (!this.allowed('google-callback', req)) throw new GoogleError('too many attempts');
      if (!this.google.enabled) return this.fail(res, 'off');
      const flow = this.readFlow(req.cookies?.[GOOGLE_COOKIE]);
      const { state, code, error } = req.query;
      if (typeof state !== 'string' || !safeEqual(state, flow.state)) {
        throw new GoogleError('state does not match');
      }
      if (error === 'access_denied') return this.fail(res, 'cancelled');
      if (error !== undefined || typeof code !== 'string' || !code || code.length > 2000) {
        throw new GoogleError('no code');
      }
      const who = await this.google.identify({
        code,
        verifier: flow.verifier,
        nonce: flow.nonce,
        redirectUri: this.redirectUri(),
      });
      // Staff accounts live on a reserved domain; no mailbox there can exist.
      if (isReservedEmail(who.email)) throw new GoogleError('reserved address');
      const { result, token } = await this.auth.googleSignIn({
        ...who,
        locale: flow.locale,
        userAgent: req.header('user-agent'),
      });
      if (result === 'use_password' || result === 'refused') return this.fail(res, result);
      setSessionCookies(res, this.env, token);
      const next = safeNextPath(flow.next, this.origin);
      res.redirect(
        302,
        result === 'mfa_required'
          ? `${this.origin}/login/mfa?next=${encodeURIComponent(next)}`
          : `${this.origin}${next}`,
      );
    } catch (err) {
      // Never the code, a token, an address or an answer's body: an unexpected error's
      // message may carry any of them, so only its kind is logged.
      this.log.warn(
        `Sign-in failed: ${err instanceof GoogleError ? err.message : (err as Error).name}`,
      );
      this.fail(res, 'failed');
    }
  }

  private readFlow(cookie: unknown): z.infer<typeof Flow> {
    try {
      if (typeof cookie === 'string') return Flow.parse(JSON.parse(cookie));
    } catch {
      // Falls through: not what `start` wrote.
    }
    throw new GoogleError('no or unreadable cookie');
  }

  private allowed(what: string, req: AuthedRequest): boolean {
    try {
      this.limiter.hit(`${what}:${clientIp(req, this.env.PROXY_SHARED_SECRET)}`, 60, FIFTEEN_MIN);
      return true;
    } catch {
      return false;
    }
  }

  private redirectUri(): string {
    return `${this.origin}/v1/auth/google/callback`;
  }

  private fail(res: Response, why: Failure): void {
    res.redirect(302, `${this.origin}/login?error=google_${why}`);
  }

  private noStore(res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
  }

  private cookie(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: COOKIE_PATH,
    };
  }
}
