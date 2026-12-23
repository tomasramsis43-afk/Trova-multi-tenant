'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { tr } from '../../../lib/i18n';

// A link is spent once, even when the page is remounted (choosing English does that).
const sent = new Map<string, Promise<unknown>>();

function verify(token: string): Promise<unknown> {
  const request =
    sent.get(token) ?? api('/v1/auth/verify-email', { method: 'POST', body: { token } });
  sent.set(token, request);
  // A failed call may be tried again.
  request.catch(() => sent.delete(token));
  return request;
}

function Verify() {
  const token = useSearchParams().get('token') ?? '';
  const [state, setState] = useState<'working' | 'done' | string>('working');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!token) {
      setState(tr('الرابط ناقص. افتح الرابط من رسالة التأكيد كما هو.'));
      return;
    }
    verify(token)
      .then(() => setState('done'))
      .catch((err: unknown) => setState(messageFor(err)));
  }, [token]);

  if (state === 'working') {
    return (
      <AuthCard title={tr('تأكيد البريد الإلكتروني')}>
        <Loading label={tr('جارٍ تأكيد بريدك')} />
      </AuthCard>
    );
  }
  if (state === 'done') {
    return (
      <AuthCard title={tr('تم تأكيد بريدك')} subtitle={tr('سجّل الدخول الآن لإنشاء شركتك.')}>
        <Link className="t-btn t-btn-primary t-btn-lg" href="/login">
          {tr('تسجيل الدخول')}
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title={tr('لم نتمكن من تأكيد بريدك')}>
      <Alert tone="bad" title={state} />
      <Link className="t-btn t-btn-secondary t-btn-lg" href="/login">
        {tr('العودة إلى تسجيل الدخول')}
      </Link>
    </AuthCard>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <Verify />
    </Suspense>
  );
}
