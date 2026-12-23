'use client';

import { useEffect } from 'react';

/** Keeps the cashier screen opening without a network. Off in development. */
export function RegisterServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    void navigator.serviceWorker?.register('/sw.js');
  }, []);
  return null;
}
