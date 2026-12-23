'use client';

import { useEffect } from 'react';
import { LANG_KEY } from '../../lib/i18n';

/** Keeps the cashier screen opening without a network. Off in development. */
export function RegisterServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    void navigator.serviceWorker?.register('/sw.js');
    try {
      if (localStorage.getItem(LANG_KEY) !== 'en') return;
    } catch {
      return; // Storage is blocked, so no language was chosen.
    }
    void navigator.serviceWorker?.ready.then((registration) => {
      const urls = performance.getEntriesByType('resource').map((entry) => entry.name);
      registration.active?.postMessage({ type: 'cache-build-files', urls });
    });
  }, []);
  return null;
}
