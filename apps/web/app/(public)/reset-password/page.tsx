'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Field, SubmitButton } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { tr } from '../../../lib/i18n';

function ResetForm() {
  const token = useSearchParams().get('token') ?? '';
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const tooShort = password.length > 0 && password.length < 10;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 10) return;
    setBusy(true);
    setError(null);
    try {
      await api('/v1/auth/reset-password', { method: 'POST', body: { token, password } });
      setDone(true);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthCard
        title={tr('تم تغيير كلمة المرور')}
        subtitle={tr('سجّلنا خروجك من كل الأجهزة. ادخل الآن بكلمة المرور الجديدة.')}
      >
        <Link className="t-btn t-btn-primary t-btn-lg" href="/login">
          {tr('تسجيل الدخول')}
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={tr('كلمة مرور جديدة')}>
      {!token ? (
        <Alert tone="bad" title={tr('الرابط ناقص. افتح الرابط من الرسالة كما هو.')} />
      ) : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      <form onSubmit={submit} noValidate>
        <Field
          label={tr('كلمة المرور الجديدة')}
          type="password"
          autoComplete="new-password"
          dir="ltr"
          required
          minLength={10}
          hint={tr('10 أحرف على الأقل.')}
          error={tooShort ? tr('كلمة المرور أقصر من 10 أحرف.') : null}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <SubmitButton busy={busy}>{tr('حفظ كلمة المرور')}</SubmitButton>
      </form>
    </AuthCard>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetForm />
    </Suspense>
  );
}
