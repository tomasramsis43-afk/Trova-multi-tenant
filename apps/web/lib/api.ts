// Calls to the Trova API. The web app and the API share one origin: next.config.ts
// forwards /v1/* to the API, so the session cookie is first-party and the CSRF
// cookie is readable here (docs/SECURITY.md, double-submit cookie).

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

/** The server asked an owner for two-step sign-in. */
export const MFA_EVENT = 'trova:mfa-required';

const CSRF_COOKIE = 'trova_csrf';

/** Reads one cookie from a cookie header string. */
export function readCookie(cookieHeader: string, name: string): string | null {
  for (const part of cookieHeader.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** Pulls the error code out of a Nest error body, whatever its shape. */
export function errorCode(
  status: number,
  body: unknown,
): { code: string; details: Record<string, unknown> } {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    if (typeof b.code === 'string') return { code: b.code, details: b };
    const msg = b.message;
    if (
      msg &&
      typeof msg === 'object' &&
      typeof (msg as Record<string, unknown>).code === 'string'
    ) {
      return {
        code: (msg as Record<string, string>).code!,
        details: msg as Record<string, unknown>,
      };
    }
    if (status === 400) return { code: 'VALIDATION_FAILED', details: b };
  }
  if (status === 401) return { code: 'NOT_SIGNED_IN', details: {} };
  if (status === 403) return { code: 'PERMISSION_DENIED', details: {} };
  if (status === 404) return { code: 'NOT_FOUND', details: {} };
  if (status === 413) return { code: 'FILE_TOO_LARGE', details: {} };
  if (status === 429) return { code: 'RATE_LIMITED', details: {} };
  return { code: status >= 500 ? 'SERVER_ERROR' : 'REQUEST_FAILED', details: {} };
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export async function api<T>(
  path: string,
  init: { method?: Method; body?: unknown } = {},
): Promise<T> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') {
    const csrf = typeof document === 'undefined' ? null : readCookie(document.cookie, CSRF_COOKIE);
    if (csrf) headers['x-csrf-token'] = csrf;
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR');
  }
  return readResponse<T>(res);
}

/** The body of an answer, or its error: the same for a request started before the app loaded. */
export async function readResponse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const { code, details } = errorCode(res.status, body);
    // The days of grace may have run out while the page was open: the session is read again.
    if (code === 'MFA_SETUP_REQUIRED' && typeof window !== 'undefined') {
      window.dispatchEvent(new Event(MFA_EVENT));
    }
    throw new ApiError(res.status, code, details);
  }
  return body as T;
}
