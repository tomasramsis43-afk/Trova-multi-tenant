'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';

export default function SiteError({
  error,
  retry,
  reset,
}: {
  error: Error;
  retry?: () => void;
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);
  return (
    <div className="st-loading" role="alert">
      <h1 className="st-h1">تعذر فتح الصفحة</h1>
      <p>ربما يحتاج الموقع لحظات ليستيقظ. أعد المحاولة بعد قليل.</p>
      <button type="button" className="st-btn st-btn-fill st-btn-big" onClick={retry ?? reset}>
        إعادة المحاولة
      </button>
    </div>
  );
}
