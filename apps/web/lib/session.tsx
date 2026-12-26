'use client';

import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api, ApiError, MFA_EVENT, readResponse } from './api';
import { takeEarlySession } from './early-session';
import { accountLanguage } from './i18n/account';
import { useLocale } from './i18n/locale-root';
import type { Access } from './nav';

export interface Company {
  id: string;
  legalName: string;
  tradeName: string | null;
  countryCode: string;
}

export interface Me {
  user: {
    id: string;
    email: string;
    phone: string | null;
    /** Absent from a server that does not store it yet. */
    locale?: 'ar' | 'en' | null;
    emailVerifiedAt: string | null;
    mfaEnabled: boolean;
    /** False when the code is asked only for the owner panel. Absent from an older server. */
    mfaAtLogin?: boolean;
    /** False for an account made through Google with no password yet. Absent from an older server. */
    hasPassword?: boolean;
    /** An employee account without email. */
    staff?: boolean;
    mustChangePassword?: boolean;
  };
  companies: Company[];
  activeCompanyId: string | null;
}

interface SessionValue {
  me: Me;
  access: Access;
  refresh: () => Promise<void>;
  switchCompany: (companyId: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}

export function loginPath(next: string): string {
  return next && next !== '/' ? `/login?next=${encodeURIComponent(next)}` : '/login';
}

/**
 * Where a signed-in visit has to go before the app opens: sign in, finish the
 * second step, pick or create a company, or (company owners) turn on MFA.
 */
export type Gate =
  | { kind: 'ok'; me: Me; access: Access }
  | { kind: 'redirect'; to: string }
  | { kind: 'error'; error: unknown };

/** The answer asked for before the app loaded, or a new request where it never arrived. */
function read<T>(path: string, early: Promise<Response> | undefined): Promise<T> {
  if (!early) return api<T>(path);
  return early.then(
    (res) => readResponse<T>(res),
    () => api<T>(path),
  );
}

export async function loadSession(path: string): Promise<Gate> {
  const early = takeEarlySession();
  // Asked together to save a round trip; `me` is still judged first.
  const meAsked = read<Me>('/v1/me', early?.['/v1/me']);
  const accessAsked = read<{ access: Access | null }>('/v1/me/access', early?.['/v1/me/access']);
  // Not looked at when `me` decides alone.
  accessAsked.catch(() => undefined);
  try {
    const me = await meAsked;
    if (!me.activeCompanyId) return { kind: 'redirect', to: '/onboarding' };
    const { access } = await accessAsked;
    if (!access) return { kind: 'redirect', to: '/onboarding' };
    if (access.mfaSetupRequired && path !== '/account/security') {
      return { kind: 'redirect', to: '/account/security?required=1' };
    }
    return { kind: 'ok', me, access };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'PASSWORD_CHANGE_REQUIRED') {
      return { kind: 'redirect', to: `/login/password?next=${encodeURIComponent(path)}` };
    }
    if (err instanceof ApiError && err.code === 'MFA_REQUIRED') {
      return { kind: 'redirect', to: `/login/mfa?next=${encodeURIComponent(path)}` };
    }
    if (err instanceof ApiError && (err.status === 401 || err.code === 'NOT_SIGNED_IN')) {
      return { kind: 'redirect', to: loginPath(path) };
    }
    return { kind: 'error', error: err };
  }
}

export function SessionProvider({
  children,
  fallback,
  failed,
}: {
  children: ReactNode;
  fallback: ReactNode;
  failed: (retry: () => void) => ReactNode;
}) {
  const router = useRouter();
  const path = usePathname();
  const [state, setState] = useState<{ me: Me; access: Access } | null>(null);
  const [error, setError] = useState(false);

  const pathRef = useRef(path);
  pathRef.current = path;

  const load = useCallback(async () => {
    const gate = await loadSession(pathRef.current);
    if (gate.kind === 'redirect') {
      router.replace(gate.to);
      return;
    }
    if (gate.kind === 'error') {
      setError(true);
      return;
    }
    setError(false);
    setState({ me: gate.me, access: gate.access });
  }, [router]);

  // Read the session once; moving between pages keeps it. A redirect to another
  // page of this layout leaves it unread, so the next page reads it.
  useEffect(() => {
    if (!state) void load();
  }, [load, path, state]);

  useEffect(() => {
    const again = () => void load();
    window.addEventListener(MFA_EVENT, again);
    return () => window.removeEventListener(MFA_EVENT, again);
  }, [load]);

  // The language saved on the account wins over the one this device remembers.
  const { setLang } = useLocale();
  useEffect(() => {
    const lang = state && accountLanguage(state.me.user);
    if (lang) setLang(lang);
  }, [state, setLang]);

  // A company owner without MFA can open the security page only.
  useEffect(() => {
    if (state?.access.mfaSetupRequired && path !== '/account/security') {
      router.replace('/account/security?required=1');
    }
  }, [state, path, router]);

  const value = useMemo<SessionValue | null>(() => {
    if (!state) return null;
    return {
      ...state,
      refresh: load,
      switchCompany: async (companyId: string) => {
        await api('/v1/session/company', { method: 'POST', body: { companyId } });
        router.replace('/');
        await load();
      },
      signOut: async () => {
        try {
          await api('/v1/auth/logout', { method: 'POST' });
        } finally {
          window.location.assign('/login');
        }
      },
    };
  }, [state, load, router]);

  if (error) return failed(() => void load());
  if (!value) return fallback;
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
