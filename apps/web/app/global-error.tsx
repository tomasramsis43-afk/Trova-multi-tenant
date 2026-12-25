'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';
import { tr } from '../lib/i18n';

const PETAL = 'M30 30C30 15 19 4 4 4C4 19 15 30 30 30Z';

/** Last resort when the root layout itself fails: it has to render its own document. */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="ar" dir="rtl">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px 16px',
          boxSizing: 'border-box',
          background: '#eceef6',
          color: '#1d1a45',
          fontFamily: 'system-ui, sans-serif',
          textAlign: 'center',
        }}
      >
        <main
          style={{
            width: 'min(420px, 100%)',
            boxSizing: 'border-box',
            padding: '32px 24px',
            background: '#ffffff',
            borderRadius: 24,
          }}
        >
          <svg width="48" height="48" viewBox="0 0 64 64" aria-hidden="true">
            {['#8db9f0', '#f5b69e', '#2e2a6b', '#b7a6ee'].map((color, i) => (
              <path key={color} d={PETAL} fill={color} transform={`rotate(${i * 90} 32 32)`} />
            ))}
          </svg>
          <h1 style={{ fontSize: 22, margin: '12px 0 24px' }}>{tr('حدث خطأ غير متوقع')}</h1>
          <button
            type="button"
            onClick={reset}
            style={{
              minHeight: 44,
              padding: '0 24px',
              border: 0,
              borderRadius: 999,
              background: '#1d1a45',
              color: '#ffffff',
              font: 'inherit',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {tr('حاول مرة أخرى')}
          </button>
        </main>
      </body>
    </html>
  );
}
