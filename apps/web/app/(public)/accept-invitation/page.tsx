'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Loading } from '../../../components/ui';
import { api, ApiError } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { loginPath, type Me } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

function Accept() {
  const router = useRouter();
  const token = useSearchParams().get('token') ?? '';
  const here = `/accept-invitation?token=${encodeURIComponent(token)}`;
  const [me, setMe] = useState<Me | null | 'loading'>('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Me>('/v1/me')
      .then(setMe)
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'MFA_REQUIRED') {
          router.replace(`/login/mfa?next=${encodeURIComponent(here)}`);
          return;
        }
        setMe(null);
      });
  }, [router, here]);

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      await api('/v1/invitations/accept', { method: 'POST', body: { token } });
      router.replace('/');
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'USER_LIMIT_REACHED'
          ? tr('وصلت الشركة إلى الحد الأقصى للمستخدمين في اشتراكها. اطلب من المالك زيادة الحد.')
          : messageFor(err),
      );
      setBusy(false);
    }
  }

  if (me === 'loading') {
    return (
      <AuthCard title={tr('دعوة للانضمام')}>
        <Loading />
      </AuthCard>
    );
  }
  if (!token) {
    return (
      <AuthCard title={tr('دعوة للانضمام')}>
        <Alert tone="bad" title={tr('الرابط ناقص. افتح الرابط من رسالة الدعوة كما هو.')} />
      </AuthCard>
    );
  }
  if (!me) {
    return (
      <AuthCard
        title={tr('دعوة للانضمام إلى شركة')}
        subtitle={tr(
          'سجّل الدخول بالبريد الذي وصلته الدعوة. إن لم يكن لديك حساب فأنشئه بنفس البريد ثم افتح رابط الدعوة مرة أخرى.',
        )}
      >
        <Link className="t-btn t-btn-primary t-btn-lg" href={loginPath(here)}>
          {tr('تسجيل الدخول')}
        </Link>
        <Link
          className="t-btn t-btn-secondary t-btn-lg"
          href={`/register?next=${encodeURIComponent(here)}`}
        >
          {tr('إنشاء حساب')}
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard
      title={tr('دعوة للانضمام إلى شركة')}
      subtitle={
        <>
          {tr('ستنضم بحساب')} <b dir="ltr">{me.user.email}</b>
          {tr('. الدعوة تعمل فقط إذا أُرسلت إلى هذا البريد.')}
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <button
        type="button"
        className="t-btn t-btn-primary t-btn-lg"
        onClick={accept}
        disabled={busy}
        aria-busy={busy}
      >
        {busy ? <span className="t-spin" aria-hidden="true" /> : null}
        {tr('قبول الدعوة')}
      </button>
    </AuthCard>
  );
}

export default function AcceptInvitationPage() {
  return (
    <Suspense>
      <Accept />
    </Suspense>
  );
}
