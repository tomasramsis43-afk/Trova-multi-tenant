'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { AuthCard } from '../../../../components/auth-card';
import { Alert, Field, SubmitButton } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { tr } from '../../../../lib/i18n';
import { safeNext } from '../../../../lib/nav';

function PasswordForm() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 10) return setError(tr('كلمة المرور 10 أحرف على الأقل.'));
    if (password !== again) return setError(tr('كلمتا المرور غير متطابقتين.'));
    setBusy(true);
    setError(null);
    try {
      await api('/v1/me/password', {
        method: 'POST',
        body: { currentPassword: current, newPassword: password },
      });
      router.replace(next);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <AuthCard
      title={tr('تغيير كلمة المرور')}
      subtitle={tr('اختر كلمة مرور خاصة بك، 10 أحرف على الأقل.')}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <form onSubmit={submit} noValidate>
        <Field
          label={tr('كلمة المرور الحالية')}
          type="password"
          autoComplete="current-password"
          dir="ltr"
          required
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
        <Field
          label={tr('كلمة المرور الجديدة')}
          type="password"
          autoComplete="new-password"
          dir="ltr"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Field
          label={tr('أعد كتابة كلمة المرور الجديدة')}
          type="password"
          autoComplete="new-password"
          dir="ltr"
          required
          value={again}
          onChange={(e) => setAgain(e.target.value)}
        />
        <SubmitButton busy={busy}>{tr('حفظ')}</SubmitButton>
      </form>
    </AuthCard>
  );
}

export default function PasswordPage() {
  return (
    <Suspense>
      <PasswordForm />
    </Suspense>
  );
}
