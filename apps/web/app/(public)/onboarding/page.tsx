'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Field, Loading, SubmitButton } from '../../../components/ui';
import { api, ApiError } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { loginPath, type Me } from '../../../lib/session';

const COUNTRIES = [
  { code: 'SA', name: 'السعودية', hint: 'العملة الأساسية ريال سعودي، والتوقيت توقيت الرياض.' },
  { code: 'EG', name: 'مصر', hint: 'العملة الأساسية جنيه مصري، والتوقيت توقيت القاهرة.' },
] as const;

export default function OnboardingPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [legalName, setLegalName] = useState('');
  const [tradeName, setTradeName] = useState('');
  const [country, setCountry] = useState<'SA' | 'EG'>('SA');
  const [vatNumber, setVatNumber] = useState('');
  const [crNumber, setCrNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Me>('/v1/me')
      .then(setMe)
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'MFA_REQUIRED') {
          router.replace('/login/mfa?next=/onboarding');
        } else router.replace(loginPath('/onboarding'));
      });
  }, [router]);

  async function open(companyId: string) {
    setBusy(true);
    try {
      await api('/v1/session/company', { method: 'POST', body: { companyId } });
      router.replace('/');
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (legalName.trim().length < 2) {
      setError('اكتب الاسم القانوني للشركة كما في السجل التجاري.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('/v1/companies', {
        method: 'POST',
        body: {
          legalName: legalName.trim(),
          countryCode: country,
          ...(tradeName.trim() ? { tradeName: tradeName.trim() } : {}),
          ...(vatNumber.trim() ? { vatNumber: vatNumber.trim() } : {}),
          ...(crNumber.trim() ? { crNumber: crNumber.trim() } : {}),
        },
      });
      router.replace('/');
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  if (!me) {
    return (
      <AuthCard title="شركتك">
        <Loading />
      </AuthCard>
    );
  }

  const countryHint = COUNTRIES.find((c) => c.code === country)!.hint;

  return (
    <AuthCard
      wide
      title={me.companies.length ? 'اختر شركة أو أنشئ شركة جديدة' : 'أنشئ شركتك'}
      subtitle="تبدأ فترة تجربة مجانية لمدة 14 يومًا لكل الوحدات."
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {me.companies.length ? (
        <div className="t-menu" style={{ position: 'static', boxShadow: 'var(--e1)' }}>
          <span className="t-menu-label">شركاتك</span>
          {me.companies.map((c) => (
            <button
              key={c.id}
              type="button"
              className="t-menu-item"
              onClick={() => open(c.id)}
              disabled={busy}
            >
              {c.tradeName ?? c.legalName}
              <span className="t-faint t-push">{c.countryCode === 'EG' ? 'مصر' : 'السعودية'}</span>
            </button>
          ))}
        </div>
      ) : null}
      <form onSubmit={submit} noValidate>
        <Field
          label="الاسم القانوني للشركة"
          required
          hint="كما في السجل التجاري. يظهر على الفواتير."
          value={legalName}
          onChange={(e) => setLegalName(e.target.value)}
        />
        <Field
          label="الاسم التجاري (اختياري)"
          value={tradeName}
          onChange={(e) => setTradeName(e.target.value)}
        />
        <fieldset className="t-field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="t-label">الدولة</legend>
          <div className="t-seg" role="radiogroup" aria-label="الدولة">
            {COUNTRIES.map((c) => (
              <button
                key={c.code}
                type="button"
                role="radio"
                aria-checked={country === c.code}
                onClick={() => setCountry(c.code)}
              >
                {c.name}
              </button>
            ))}
          </div>
          <span className="t-hint">{countryHint} لا يمكن تغيير الدولة والعملة بعد الإنشاء.</span>
        </fieldset>
        <div className="t-grid-2">
          <Field
            label="الرقم الضريبي (اختياري)"
            dir="ltr"
            inputMode="numeric"
            value={vatNumber}
            onChange={(e) => setVatNumber(e.target.value)}
          />
          <Field
            label="رقم السجل التجاري (اختياري)"
            dir="ltr"
            value={crNumber}
            onChange={(e) => setCrNumber(e.target.value)}
          />
        </div>
        <SubmitButton busy={busy}>إنشاء الشركة</SubmitButton>
      </form>
    </AuthCard>
  );
}
