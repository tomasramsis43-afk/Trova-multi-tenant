'use client';

import { useEffect, useState, type MouseEvent } from 'react';
import { api } from '../lib/api';
import { isEn, tr } from '../lib/i18n';

/** Google's mark in its four colours, as its sign-in guidelines ask. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/**
 * Sign in or up with Google, then the divider before the form. Nothing at all until the server
 * says it is set up, so an older server or a failed request leaves the page as it was.
 */
export function GoogleButton({ next }: { next: string }) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ google?: boolean }>('/v1/auth/providers')
      .then((r) => setOn(r?.google === true))
      .catch(() => undefined);
    // Back from Google: the browser may show this page as it was left.
    const reset = () => setBusy(false);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  if (!on) return null;

  function go(e: MouseEvent) {
    // Opening it in another tab leaves this page as it is.
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (busy) e.preventDefault();
    setBusy(true);
  }

  return (
    <>
      {/* A full page load, not a client-side route: the server answers with a redirect. */}
      <a
        className="t-btn t-btn-secondary t-btn-lg"
        href={`/v1/auth/google/start?next=${encodeURIComponent(next)}&locale=${isEn() ? 'en' : 'ar'}`}
        onClick={go}
        aria-busy={busy}
      >
        {busy ? <span className="t-spin" aria-hidden="true" /> : <GoogleMark />}
        {tr('المتابعة بحساب Google')}
      </a>
      <div className="t-or">{tr('أو')}</div>
    </>
  );
}
