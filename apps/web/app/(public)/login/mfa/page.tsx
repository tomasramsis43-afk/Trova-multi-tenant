'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { AuthCard } from '../../../../components/auth-card';
import { Alert, Field, SubmitButton } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { safeNext } from '../../../../lib/nav';
import { tr } from '../../../../lib/i18n';

function MfaForm() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/v1/auth/mfa/verify', { method: 'POST', body: { code: code.replace(/\s/g, '') } });
      router.replace(next);
    } catch (err) {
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
