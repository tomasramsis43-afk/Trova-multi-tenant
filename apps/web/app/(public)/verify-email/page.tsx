'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';

function Verify() {
  const token = useSearchParams().get('token') ?? '';
  const [state, setState] = useState<'working' | 'done' | string>('working');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!token) {
      setState('الرابط ناقص. افتح الرابط من رسالة التأكيد كما هو.');
      return;
    }
    api('/v1/auth/verify-email', { method: 'POST', body: { token } })
      .then(() => setState('done'))
      .catch((err: unknown) => setState(messageFor(err)));
  }, [token]);

  if (state === 'working') {
    return (
      <AuthCard title="تأكيد البريد الإلكتروني">
        <Loading label="جارٍ تأكيد بريدك" />
      </AuthCard>
    );
  }
  if (state === 'done') {
    return (
      <AuthCard title="تم تأكيد بريدك" subtitle="سجّل الدخول الآن لإنشاء شركتك.">
        <Link className="t-btn t-btn-primary t-btn-lg" href="/login">
          تسجيل الدخول
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="لم نتمكن من تأكيد بريدك">
      <Alert tone="bad" title={state} />
      <Link className="t-btn t-btn-secondary t-btn-lg" href="/login">
        العودة إلى تسجيل الدخول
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
