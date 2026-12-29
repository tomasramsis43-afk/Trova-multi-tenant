'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AppPicker } from '../../../components/apps/app-picker';
import { IndustryPicker } from '../../../components/apps/industry-picker';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Field, Loading, SubmitButton } from '../../../components/ui';
import { api, ApiError } from '../../../lib/api';
import { appName, offeredTo, industryOf, presetOf } from '../../../lib/apps';
import { journeyOf } from '../../../lib/journey';
import { messageFor } from '../../../lib/errors';
import { loginPath, type Me } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

const COUNTRIES = [
  { code: 'SA', name: 'السعودية', hint: 'العملة الأساسية ريال سعودي، والتوقيت توقيت الرياض.' },
  { code: 'EG', name: 'مصر', hint: 'العملة الأساسية جنيه مصري، والتوقيت توقيت القاهرة.' },
] as const;

/**
 * What the visitor picked on the public site (same address, so same storage), as an industry here.
 * Its "shop or wholesale" covers several, so that one is left to the user.
 */
const SITE_ACTIVITY = 'trova-activity';
const FROM_SITE: Readonly<Record<string, string>> = {
  restaurant: 'restaurant',
  contracting: 'contracting',
  factory: 'factory',
  maintenance: 'field_service',
  online: 'ecommerce',
};

function siteChoice() {
  try {
    return industryOf(FROM_SITE[window.localStorage.getItem(SITE_ACTIVITY) ?? '']);
  } catch {
    return null;
  }
}

function forgetSiteChoice() {
  try {
    window.localStorage.removeItem(SITE_ACTIVITY);
  } catch {
    /* private mode */
  }
}

export default function OnboardingPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [legalName, setLegalName] = useState('');
  const [tradeName, setTradeName] = useState('');
  const [country, setCountry] = useState<'SA' | 'EG'>('SA');
  const [vatNumber, setVatNumber] = useState('');
  const [crNumber, setCrNumber] = useState('');
  const [step, setStep] = useState<'company' | 'apps'>('company');
  const [sector, setSector] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Me>('/v1/me')
      .then(async (m) => {
        // Just signed in, with one company: there is nothing to choose.
        const [only, more] = m.companies;
        if (!m.activeCompanyId && only && !more) {
          try {
            await api('/v1/session/company', { method: 'POST', body: { companyId: only.id } });
            return router.replace('/');
          } catch {
            /* the list below shows why when it is picked */
          }
        }
        // Only for a first company: an old visit to the site says nothing about another one.
        const chosen = m.companies.length ? null : siteChoice();
        if (chosen) {
          setSector(chosen.key);
          setPicked(presetOf(chosen));
        }
        setMe(m);
      })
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

  function toApps(e: FormEvent) {
    e.preventDefault();
    if (legalName.trim().length < 2) {
      setError(tr('اكتب الاسم القانوني للشركة كما في السجل التجاري.'));
      return;
    }
    setError(null);
    setStep('apps');
    window.scrollTo?.(0, 0);
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!sector) {
      setError(tr('اختر نشاط شركتك أولًا.'));
      window.scrollTo?.(0, 0);
      return;
    }
    setBusy(true);
    setError(null);
    const body = {
      legalName: legalName.trim(),
      countryCode: country,
      ...(tradeName.trim() ? { tradeName: tradeName.trim() } : {}),
      ...(vatNumber.trim() ? { vatNumber: vatNumber.trim() } : {}),
      ...(crNumber.trim() ? { crNumber: crNumber.trim() } : {}),
      sector,
      modules: [...picked],
    };
    const post = (more: object) =>
      api('/v1/companies', { method: 'POST', body: { ...body, ...more } });
    try {
      if (journeyOf(sector)) {
        // An older server refuses the field it does not know; the company is made without it.
        await post({ starter: true }).catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 400) return post({});
          throw err;
        });
      } else await post({});
      forgetSiteChoice();
      router.replace('/');
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  if (!me) {
    return (
      <AuthCard title={tr('شركتك')}>
        <Loading />
      </AuthCard>
    );
  }

  if (step === 'apps') {
    const later = industryOf(sector)?.later ?? [];
    const picker = (
      <>
        <div>
          <h2 style={{ fontSize: 'var(--fs-18)', margin: 0 }}>{tr('الأقسام')}</h2>
          <p className="t-hint">
            {tr('فعّلنا الأقسام المناسبة لنشاطك. عدّلها كما تريد.')}
            {later.length > 0
              ? ` ${tr('ويناسب نشاطك وسيتاح لاحقًا: {apps}.', {
                  apps: later.map((k) => tr(appName(k))).join(tr('، ')),
                })}`
              : ''}
          </p>
        </div>
        <AppPicker
          picked={picked}
          offered={offeredTo(industryOf(sector))}
          onChange={setPicked}
          disabled={busy}
        />
      </>
    );
    return (
      <AuthCard
        wide="xl"
        title={tr('ما نشاط شركتك؟')}
        subtitle={tr('نختار لك الأقسام المناسبة، وتقدر تغيّرها طوال فترة التجربة.')}
      >
        {error ? <Alert tone="bad" title={error} /> : null}
        <form onSubmit={create} noValidate>
          <IndustryPicker
            value={sector}
            disabled={busy}
            onPick={(i) => {
              setSector(i.key);
              setPicked(presetOf(i));
            }}
          />
          {sector && journeyOf(sector) ? (
            <>
              <Alert tone="info" title={tr('سنجهّز لك الحسابات والضريبة والقائمة على نشاطك.')} />
              <details className="t-disclosure">
                <summary>{tr('اختيار الأقسام بنفسي')}</summary>
                {picker}
              </details>
            </>
          ) : sector ? (
            picker
          ) : null}
          <div className="t-row">
            <SubmitButton busy={busy}>{tr('إنشاء الشركة')}</SubmitButton>
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-lg"
              onClick={() => setStep('company')}
              disabled={busy}
            >
              {tr('رجوع')}
            </button>
          </div>
        </form>
      </AuthCard>
    );
  }

  const countryHint = COUNTRIES.find((c) => c.code === country)!.hint;

  return (
    <AuthCard
      wide
      title={me.companies.length ? tr('اختر شركة أو أنشئ شركة جديدة') : tr('أنشئ شركتك')}
      subtitle={tr('تبدأ فترة تجربة مجانية لمدة 14 يومًا.')}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {me.companies.length ? (
        <div className="t-menu" style={{ position: 'static', boxShadow: 'var(--e1)' }}>
          <span className="t-menu-label">{tr('شركاتك')}</span>
          {me.companies.map((c) => (
            <button
              key={c.id}
              type="button"
              className="t-menu-item"
              onClick={() => open(c.id)}
              disabled={busy}
            >
              {c.tradeName ?? c.legalName}
              <span className="t-faint t-push">
                {c.countryCode === 'EG' ? tr('مصر') : tr('السعودية')}
              </span>
            </button>
          ))}
        </div>
      ) : null}
      <form onSubmit={toApps} noValidate>
        <Field
          label={tr('الاسم القانوني للشركة')}
          required
          hint={tr('كما في السجل التجاري. يظهر على الفواتير.')}
          value={legalName}
          onChange={(e) => setLegalName(e.target.value)}
        />
        <Field
          label={tr('الاسم التجاري (اختياري)')}
          value={tradeName}
          onChange={(e) => setTradeName(e.target.value)}
        />
        <fieldset className="t-field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="t-label">{tr('الدولة')}</legend>
          <div className="t-seg" role="radiogroup" aria-label={tr('الدولة')}>
            {COUNTRIES.map((c) => (
              <button
                key={c.code}
                type="button"
                role="radio"
                aria-checked={country === c.code}
                onClick={() => setCountry(c.code)}
              >
                {tr(c.name)}
              </button>
            ))}
          </div>
          <span className="t-hint">
            {tr(countryHint)} {tr('لا يمكن تغيير الدولة والعملة بعد الإنشاء.')}
          </span>
        </fieldset>
        <div className="t-grid-2">
          <Field
            label={tr('الرقم الضريبي (اختياري)')}
            dir="ltr"
            inputMode="numeric"
            value={vatNumber}
            onChange={(e) => setVatNumber(e.target.value)}
          />
          <Field
            label={tr('رقم السجل التجاري (اختياري)')}
            dir="ltr"
            value={crNumber}
            onChange={(e) => setCrNumber(e.target.value)}
          />
        </div>
        <SubmitButton busy={busy}>{tr('التالي: اختيار الأقسام')}</SubmitButton>
      </form>
    </AuthCard>
  );
}
