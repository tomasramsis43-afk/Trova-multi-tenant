'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Field, SubmitButton } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { tr } from '../../../lib/i18n';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/v1/auth/forgot-password', { method: 'POST', body: { email } });
      setDone(true);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard
      title={tr('استعادة كلمة المرور')}
      subtitle={tr('أدخل بريدك وسنرسل لك رابطًا لتعيين كلمة مرور جديدة.')}
    >
      {done ? (
        <Alert tone="info" title={tr('إذا كان البريد مسجلًا لدينا فستصلك رسالة خلال دقائق.')}>
          {tr('الرابط صالح لمدة 30 دقيقة.')}
        </Alert>
      ) : (
        <>
          {error ? <Alert tone="bad" title={error} /> : null}
          <form onSubmit={submit} noValidate>
            <Field
              label={tr('البريد الإلكتروني')}
              type="email"
              autoComplete="email"
              dir="ltr"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <SubmitButton busy={busy}>{tr('أرسل الرابط')}</SubmitButton>
          </form>
        </>
      )}
      <div className="t-auth-foot">
        <Link href="/login">{tr('العودة إلى تسجيل الدخول')}</Link>
      </div>
    </AuthCard>
  );
}
