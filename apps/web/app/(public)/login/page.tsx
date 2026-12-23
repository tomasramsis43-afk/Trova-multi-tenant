'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Field, SubmitButton } from '../../../components/ui';
import { api, ApiError } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { safeNext } from '../../../lib/nav';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get('next'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; unverified: boolean } | null>(null);
  const [resent, setResent] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ status: 'signed_in' | 'mfa_required' }>('/v1/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      router.replace(
        r.status === 'mfa_required' ? `/login/mfa?next=${encodeURIComponent(next)}` : next,
      );
    } catch (err) {
      setError({
        text: messageFor(err),
        unverified: err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED',
      });
      setBusy(false);
    }
  }

  async function resend() {
    try {
      await api('/v1/auth/resend-verification', { method: 'POST', body: { email } });
      setResent(true);
    } catch (err) {
      setError({ text: messageFor(err), unverified: false });
    }
  }

  return (
    <AuthCard title="تسجيل الدخول" subtitle="ادخل إلى حساب شركتك في Trova">
      {error ? (
        <Alert tone="bad" title={error.text}>
          {error.unverified && !resent ? (
            <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={resend}>
              أرسل رسالة التأكيد مرة أخرى
            </button>
          ) : null}
        </Alert>
      ) : null}
      {resent ? <Alert tone="info" title="أرسلنا رسالة تأكيد جديدة إلى بريدك." /> : null}
      <form onSubmit={submit} noValidate>
        <Field
          label="البريد الإلكتروني"
          type="email"
          autoComplete="email"
          dir="ltr"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          label="كلمة المرور"
          type="password"
          autoComplete="current-password"
          dir="ltr"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <SubmitButton busy={busy}>دخول</SubmitButton>
      </form>
      <div className="t-auth-foot">
        <Link href="/forgot-password">نسيت كلمة المرور؟</Link>
        <span>
          ليس لديك حساب؟ <Link href="/register">إنشاء حساب</Link>
        </span>
      </div>
    </AuthCard>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
