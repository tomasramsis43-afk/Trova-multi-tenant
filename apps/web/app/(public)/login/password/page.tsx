'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { AuthCard } from '../../../../components/auth-card';
import { Alert, Field, Loading, SubmitButton } from '../../../../components/ui';
import { api, ApiError } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { tr } from '../../../../lib/i18n';
import { safeNext } from '../../../../lib/nav';
import type { Me } from '../../../../lib/session';

function PasswordForm() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  // False for an account made through Google. Null until known.
  const [has, setHas] = useState<boolean | null>(null);

  useEffect(() => {
    api<Me>('/v1/me')
      // An older server does not say: it only has accounts with a password.
      .then((me) => setHas(me.user.hasPassword !== false))
      .catch(() => setHas(true));
  }, []);

  async function signInAgain() {
    await api('/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
    const back = `/login/password?next=${encodeURIComponent(next)}`;
    window.location.assign(`/login?next=${encodeURIComponent(back)}`);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 10) return setError(tr('كلمة المرور 10 أحرف على الأقل.'));
    if (password !== again) return setError(tr('كلمتا المرور غير متطابقتين.'));
    setBusy(true);
    setError(null);
    try {
      await api('/v1/me/password', {
        method: 'POST',
        body: { ...(has ? { currentPassword: current } : {}), newPassword: password },
      });
      router.replace(next);
    } catch (err) {
      setError(messageFor(err));
      setStale(err instanceof ApiError && err.code === 'RECENT_SIGN_IN_REQUIRED');
      setBusy(false);
    }
  }

  if (has === null) {
    return (
      <AuthCard title={tr('كلمة المرور')}>
        <Loading />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={has ? tr('تغيير كلمة المرور') : tr('تعيين كلمة مرور')}
      subtitle={tr('اختر كلمة مرور خاصة بك، 10 أحرف على الأقل.')}
    >
      {error ? (
        <Alert tone="bad" title={error}>
          {stale ? (
            <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={signInAgain}>
              {tr('تسجيل الخروج')}
            </button>
          ) : null}
        </Alert>
      ) : null}
      <form onSubmit={submit} noValidate>
        {has ? (
          <Field
            label={tr('كلمة المرور الحالية')}
            type="password"
            autoComplete="current-password"
            dir="ltr"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        ) : null}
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
