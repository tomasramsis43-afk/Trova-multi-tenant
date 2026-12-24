'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Field, SubmitButton } from '../../../components/ui';
import { api, ApiError } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { safeNext } from '../../../lib/nav';
import { tr } from '../../../lib/i18n';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get('next'));
  const company = params.get('company') ?? '';
  const [staff, setStaff] = useState(company !== '');
  const [code, setCode] = useState(company);
  const [username, setUsername] = useState('');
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
        body: staff
          ? { company: code.trim(), username: username.trim(), password }
          : { email, password },
      });
      router.replace(
        r.status === 'mfa_required' ? `/login/mfa?next=${encodeURIComponent(next)}` : next,
      );
    } catch (err) {
      setError({
        text:
          staff && err instanceof ApiError && err.code === 'INVALID_CREDENTIALS'
            ? tr('كود الشركة أو اسم المستخدم أو كلمة المرور غير صحيحة.')
            : messageFor(err),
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
    <AuthCard title={tr('تسجيل الدخول')} subtitle={tr('ادخل إلى حساب شركتك في Trova')}>
      {error ? (
        <Alert tone="bad" title={error.text}>
          {error.unverified && !resent ? (
            <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={resend}>
              {tr('أرسل رسالة التأكيد مرة أخرى')}
            </button>
          ) : null}
        </Alert>
      ) : null}
      {resent ? <Alert tone="info" title={tr('أرسلنا رسالة تأكيد جديدة إلى بريدك.')} /> : null}
      <div className="t-seg" role="group" aria-label={tr('طريقة الدخول')}>
        <button type="button" aria-pressed={!staff} onClick={() => setStaff(false)}>
          {tr('بالبريد')}
        </button>
        <button type="button" aria-pressed={staff} onClick={() => setStaff(true)}>
          {tr('موظف باسم مستخدم')}
        </button>
      </div>
      <form onSubmit={submit} noValidate>
        {staff ? (
          <>
            <Field
              label={tr('كود الشركة')}
              autoComplete="organization"
              dir="ltr"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <Field
              label={tr('اسم المستخدم')}
              autoComplete="username"
              dir="ltr"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </>
        ) : (
          <Field
            label={tr('البريد الإلكتروني')}
            type="email"
            autoComplete="email"
            dir="ltr"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        )}
        <Field
          label={tr('كلمة المرور')}
          type="password"
          autoComplete="current-password"
          dir="ltr"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <SubmitButton busy={busy}>{tr('دخول')}</SubmitButton>
      </form>
      <div className="t-auth-foot">
        {staff ? (
          <span>{tr('نسيت كلمة المرور؟ اطلب من مدير شركتك تعيين كلمة جديدة.')}</span>
        ) : (
          <Link href="/forgot-password">{tr('نسيت كلمة المرور؟')}</Link>
        )}
        <span>
          {tr('ليس لديك حساب؟')} <Link href="/register">{tr('إنشاء حساب')}</Link>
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
