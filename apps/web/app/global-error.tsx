'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';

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
        style={{ fontFamily: 'system-ui, sans-serif', textAlign: 'center', padding: '4rem 1rem' }}
      >
        <h1>حدث خطأ غير متوقع</h1>
        <button type="button" onClick={reset}>
          حاول مرة أخرى
        </button>
      </body>
    </html>
  );
}
