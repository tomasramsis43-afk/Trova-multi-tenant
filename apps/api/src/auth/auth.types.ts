import type { Request } from 'express';

export interface AuthContext {
  sessionId: string;
  userId: string;
  tenantId: string | null;
  tokenHash: string;
  mfaPending: boolean;
  /** Signed in without the code, by the account's choice: asked again where it matters. */
  mfaSkipped: boolean;
  /** A temporary password set by a manager: nothing else opens until it is changed. */
  mustChangePassword: boolean;
}

export type AuthedRequest = Request & { auth?: AuthContext };

export const SESSION_COOKIE = 'trova_session';
export const CSRF_COOKIE = 'trova_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/** docs/SECURITY.md: idle timeout 12 hours, absolute 30 days. */
export const SESSION_IDLE = '12 hours';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const EMAIL_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
export const ALLOW_MFA_PENDING = 'trova:allowMfaPending';
export const ALLOW_PASSWORD_CHANGE = 'trova:allowPasswordChange';
