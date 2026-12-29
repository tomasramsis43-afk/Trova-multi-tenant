'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState, type FormEvent } from 'react';
import { AuthCard } from '../../../../components/auth-card';
import { Alert, Field, SubmitButton } from '../../../../components/ui';
import { api, ApiError } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { safeNext } from '../../../../lib/nav';
import { tr } from '../../../../lib/i18n';

function MfaForm() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The sign-in waiting for this code is gone: no code will be taken, so start again.
  const startOver = useCallback(
    (err: unknown) => {
      const gone =
        err instanceof ApiError && ['SESSION_EXPIRED', 'NOT_SIGNED_IN'].includes(err.code);
      if (gone) router.replace(`/login?error=mfa_expired&next=${encodeURIComponent(next)}`);
      return gone;
    },
    [router, next],
  );

  useEffect(() => {
    api('/v1/me').catch(startOver);
  }, [startOver]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/v1/auth/mfa/verify', { method: 'POST', body: { code: code.replace(/\s/g, '') } });
      router.replace(next);
    } catch (err) {
      if (startOver(err)) return;
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <AuthCard
      title={tr('التحقق بخطوتين')}
      subtitle={tr('أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة، أو أحد رموز الاسترداد.')}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <form onSubmit={submit} noValidate>
        <Field
          label={tr('رمز التحقق')}
          inputMode="numeric"
          autoComplete="one-time-code"
          dir="ltr"
          required
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <SubmitButton busy={busy}>{tr('تأكيد')}</SubmitButton>
      </form>
      <p>
        <Link href={`/login?next=${encodeURIComponent(next)}`}>
          {tr('العودة إلى تسجيل الدخول')}
        </Link>
      </p>
    </AuthCard>
  );
}

export default function MfaPage() {
  return (
    <Suspense>
      <MfaForm />
    </Suspense>
  );
}
