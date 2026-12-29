'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { Suspense, useCallback, useEffect, useState, type FormEvent } from 'react';
import { Icon } from '../../../../components/icon';
import { Alert, Field, Loading, SubmitButton } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDateTime } from '../../../../lib/format';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

interface SessionRow {
  id: string;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

/** A short device name from the browser's user agent. */
function deviceName(ua: string | null): string {
  if (!ua) return tr('جهاز غير معروف');
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad/.test(ua)
      ? tr('iPhone أو iPad')
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X/.test(ua)
          ? 'Mac'
          : /Linux/.test(ua)
            ? 'Linux'
            : tr('جهاز');
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : tr('متصفح');
  return tr('{browser} على {os}', { browser, os });
}

/** In place of a form that needs a password, for an account that has none yet. */
function NeedsPassword() {
  return (
    <p className="t-muted">
      {tr('لتغيير هذا الإعداد عيّن كلمة مرور لحسابك أولًا.')}{' '}
      <Link href="/login/password?next=/account/security">{tr('تعيين كلمة مرور')}</Link>
    </p>
  );
}

function MfaPanel() {
  const { me, access, refresh } = useSession();
  const router = useRouter();
  const required = useSearchParams().get('required') === '1' || access.mfaSetupRequired;
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = me.user.mfaEnabled;

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ secret: string; otpauthUri: string }>('/v1/me/mfa/setup', {
        method: 'POST',
      });
      const qr = await QRCode.toDataURL(r.otpauthUri, { margin: 1, width: 360 });
      setSetup({ secret: r.secret, qr });
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function enable(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ backupCodes: string[] }>('/v1/me/mfa/enable', {
        method: 'POST',
        body: { code: code.replace(/\s/g, '') },
      });
      setCodes(r.backupCodes);
      setSetup(null);
      setCode('');
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function disable(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/v1/me/mfa/disable', {
        method: 'POST',
        body: { password, code: code.replace(/\s/g, '') },
      });
      setPassword('');
      setCode('');
      await refresh();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    await refresh();
    setCodes(null);
    // The owner came here because the company needs MFA: go on to the company.
    if (required) router.replace('/');
  }

  if (codes) {
    return (
      <section className="t-panel" aria-labelledby="h-codes">
        <div className="t-panel-h">
          <h2 id="h-codes">{tr('تم تفعيل التحقق بخطوتين')}</h2>
          <span className="t-badge is-ok t-push">{tr('مفعّل')}</span>
        </div>
        <div className="t-panel-b" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Alert tone="warn" title={tr('احفظ رموز الاسترداد الآن. لن نعرضها مرة أخرى.')}>
            {tr('استخدم أي رمز منها مرة واحدة إذا فقدت هاتفك. اطبعها أو احفظها في مكان آمن.')}
          </Alert>
          <div className="t-codes t-num" dir="ltr">
            {codes.map((c) => (
              <code key={c}>{c}</code>
            ))}
          </div>
          <div className="t-row">
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}
            >
              {tr('نسخ الرموز')}
            </button>
            <button type="button" className="t-btn t-btn-primary" onClick={() => void finish()}>
              {tr('حفظتها، متابعة')}
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="t-panel" aria-labelledby="h-mfa">
      <div className="t-panel-h">
        <h2 id="h-mfa">{tr('التحقق بخطوتين')}</h2>
        <span className={`t-badge t-push ${enabled ? 'is-ok' : 'is-warn'}`}>
          {enabled ? tr('مفعّل') : tr('غير مفعّل')}
        </span>
      </div>
      <div className="t-panel-b" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {required && !enabled ? (
          <Alert tone="warn" title={tr('فعّل التحقق بخطوتين لتكمل.')}>
            {tr('مالك الشركة يجب أن يحمي حسابه بخطوة ثانية قبل فتح أي شاشة في الشركة.')}
          </Alert>
        ) : null}
        {error ? <Alert tone="bad" title={error} /> : null}
        {enabled ? (
          <form
            onSubmit={disable}
            style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 420 }}
          >
            <p className="t-muted">
              {me.user.mfaAtLogin === false
                ? tr('الدخول بكلمة المرور فقط. الرمز مطلوب للوحة المالك.')
                : tr('حسابك محمي برمز من تطبيق المصادقة عند كل دخول.')}
              {access.isOwner
                ? ` ${tr('لا يمكن لمالك الشركة استخدام الشركة دون هذه الحماية.')}`
                : ''}
            </p>
            {access.isOwner ? null : me.user.hasPassword === false ? (
              <NeedsPassword />
            ) : (
              <>
                <Field
                  label={tr('كلمة المرور')}
                  type="password"
                  autoComplete="current-password"
                  dir="ltr"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <Field
                  label={tr('رمز التحقق الحالي')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  dir="ltr"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <SubmitButton busy={busy} className="t-btn t-btn-danger-quiet">
                  {tr('إيقاف التحقق بخطوتين')}
                </SubmitButton>
              </>
            )}
          </form>
        ) : setup ? (
          <form
            onSubmit={enable}
            style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 420 }}
          >
            <ol
              style={{
                margin: 0,
                paddingInlineStart: 20,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <li>
                {tr(
                  'افتح تطبيق مصادقة على هاتفك، مثل Google Authenticator أو Microsoft Authenticator.',
                )}
              </li>
              <li>{tr('امسح الرمز أدناه، أو أدخل المفتاح يدويًا.')}</li>
              <li>{tr('اكتب الرمز المكوّن من 6 أرقام الظاهر في التطبيق.')}</li>
            </ol>
            <img
              className="t-qr"
              src={setup.qr}
              alt={tr('رمز QR لإضافة Trova إلى تطبيق المصادقة')}
            />
            <div className="t-field">
              <span className="t-label">{tr('المفتاح اليدوي')}</span>
              <code className="t-num" dir="ltr" style={{ wordBreak: 'break-all' }}>
                {setup.secret}
              </code>
            </div>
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
            <SubmitButton busy={busy} className="t-btn t-btn-primary">
              {tr('تفعيل')}
            </SubmitButton>
          </form>
        ) : (
          <div className="t-row">
            <p className="t-muted" style={{ flex: '1 1 260px' }}>
              {tr('أضف خطوة ثانية عند الدخول: رمز يتغير كل 30 ثانية من تطبيق على هاتفك.')}
            </p>
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={start}
              disabled={busy}
              aria-busy={busy}
            >
              {busy ? <span className="t-spin" aria-hidden="true" /> : <Icon name="shield" />}
              {tr('إعداد التحقق بخطوتين')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** Whether the code is asked at every sign-in, or only where the owner panel needs it. */
function AtLoginPanel() {
  const { me, refresh } = useSession();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asks = me.user.mfaAtLogin;
  // An older server does not send the choice, so there is nothing to offer.
  if (!me.user.mfaEnabled || asks === undefined) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/v1/me/mfa/at-login', {
        method: 'POST',
        body: { password, code: code.replace(/\s/g, ''), ask: !asks },
      });
      setPassword('');
      setCode('');
      await refresh();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="t-panel" aria-labelledby="h-at-login">
      <div className="t-panel-h">
        <h2 id="h-at-login">{tr('طلب الرمز عند الدخول')}</h2>
        <span className={`t-badge t-push ${asks ? 'is-ok' : 'is-warn'}`}>
          {asks ? tr('مفعّل') : tr('غير مفعّل')}
        </span>
      </div>
      <form
        onSubmit={save}
        className="t-panel-b"
        style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 420 }}
      >
        <p className="t-muted">
          {asks
            ? tr(
                'يمكنك الدخول بكلمة المرور فقط، ويظل الرمز مطلوبًا للوحة المالك. وعندئذ يمكن لأي شخص يعرف كلمة المرور أن يدخل شركتك.',
              )
            : tr(
                'يمكن لأي شخص يعرف كلمة المرور أن يدخل شركتك. اطلب الرمز عند كل دخول لحماية أقوى.',
              )}
        </p>
        {error ? <Alert tone="bad" title={error} /> : null}
        {me.user.hasPassword === false ? (
          <NeedsPassword />
        ) : (
          <>
            <Field
              label={tr('كلمة المرور')}
              type="password"
              autoComplete="current-password"
              dir="ltr"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Field
              label={tr('رمز التحقق الحالي')}
              inputMode="numeric"
              autoComplete="one-time-code"
              dir="ltr"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <SubmitButton busy={busy} className="t-btn t-btn-secondary">
              {asks ? tr('لا تطلب الرمز عند الدخول') : tr('اطلب الرمز عند كل دخول')}
            </SubmitButton>
          </>
        )}
      </form>
    </section>
  );
}

function SessionsPanel() {
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await api<SessionRow[]>('/v1/me/sessions'));
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function revoke(id: string) {
    try {
      await api(`/v1/me/sessions/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  async function revokeOthers() {
    try {
      await api('/v1/me/sessions/revoke-others', { method: 'POST' });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  const others = rows?.filter((r) => !r.current).length ?? 0;

  return (
    <section className="t-panel" aria-labelledby="h-sessions">
      <div className="t-panel-h">
        <h2 id="h-sessions">{tr('الأجهزة المتصلة بحسابك')}</h2>
        <button
          type="button"
          className="t-btn t-btn-secondary t-btn-sm t-push"
          onClick={revokeOthers}
          disabled={others === 0}
        >
          {tr('خروج من كل الأجهزة الأخرى')}
        </button>
      </div>
      {error ? (
        <div className="t-panel-b">
          <Alert tone="bad" title={error} />
        </div>
      ) : null}
      {!rows ? (
        <Loading />
      ) : (
        <ul className="t-list">
          {rows.map((r) => (
            <li key={r.id} className="t-list-row">
              <span className="t-ico-tile">
                <Icon name="device" size={16} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>
                  {deviceName(r.userAgent)}{' '}
                  {r.current ? <span className="t-badge is-ok">{tr('هذا الجهاز')}</span> : null}
                </div>
                <div className="t-muted" style={{ fontSize: 13 }}>
                  {tr('آخر نشاط {seen}، الدخول {created}', {
                    seen: formatDateTime(r.lastSeenAt),
                    created: formatDateTime(r.createdAt),
                  })}
                </div>
              </div>
              {r.current ? null : (
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet t-btn-sm"
                  onClick={() => revoke(r.id)}
                >
                  {tr('تسجيل خروج')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PasswordLink() {
  const { me } = useSession();
  return (
    <Link href="/login/password?next=/account/security">
      {me.user.hasPassword === false ? tr('تعيين كلمة مرور') : tr('تغيير كلمة المرور')}
    </Link>
  );
}

export default function SecurityPage() {
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الأمان والأجهزة')}</h1>
          <p className="t-muted">{tr('احمِ حسابك وراجع الأجهزة التي دخلت منها.')}</p>
        </div>
      </div>
      <Suspense fallback={<Loading />}>
        <MfaPanel />
        <AtLoginPanel />
      </Suspense>
      <SessionsPanel />
      <p>
        <PasswordLink />
      </p>
    </>
  );
}
