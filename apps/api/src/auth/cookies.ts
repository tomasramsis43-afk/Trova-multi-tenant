import type { CookieOptions, Response } from 'express';
import { newToken } from '../common/tokens.js';
import type { Env } from '../config/env.js';
import { CSRF_COOKIE, SESSION_COOKIE, SESSION_TTL_MS } from './auth.types.js';

export function sessionCookie(env: Env, httpOnly: boolean): CookieOptions {
  return {
    httpOnly,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_MS,
  };
}

/** The session and its CSRF token, however the person signed in. */
export function setSessionCookies(res: Response, env: Env, token: string): void {
  res.cookie(SESSION_COOKIE, token, sessionCookie(env, true));
  res.cookie(CSRF_COOKIE, newToken(), sessionCookie(env, false));
}
