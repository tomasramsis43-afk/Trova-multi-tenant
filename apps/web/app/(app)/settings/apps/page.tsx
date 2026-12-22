'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AppPicker } from '../../../../components/apps/app-picker';
import { IndustryPicker } from '../../../../components/apps/industry-picker';
import { Alert, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { appName, industryOf, presetOf, READY } from '../../../../lib/apps';
import { messageFor } from '../../../../lib/errors';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { CompanyView, SubscriptionView } from '../../../../lib/types';

const names = (keys: string[]) => keys.map(appName).join('، ');
const ALWAYS = new Set(READY.filter((a) => a.always).map((a) => a.key));

export default function AppsPage() {
  const { access, refresh } = useSession();
  const [status, setStatus] = useState('');
  const [current, setCurrent] = useState<{ modules: string[]; sector: string | null } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sector, setSector] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [sub, company] = await Promise.all([
        api<SubscriptionView>('/v1/subscription'),
        api<CompanyView>('/v1/company'),
      ]);
      setStatus(sub.status);
      setCurrent({ modules: sub.modules, sector: company.sector });
      setPicked(new Set(sub.modules));
      setSector(company.sector);
      setChoosing(!industryOf(company.sector));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  if (!current) return error ? <Alert tone="bad" title={error} /> : <Loading />;

  const manage = can(access, 'company.settings.manage');
  const editable = status === 'trialing' && manage;
  const industry = industryOf(sector);
  const preset = industry ? presetOf(industry) : null;
  const added = [...picked].filter((k) => !current.modules.includes(k) && !ALWAYS.has(k));
  const removed = current.modules.filter((k) => !picked.has(k));
  const extra = preset ? [...picked].filter((k) => !preset.has(k)) : [];
  const appsChanged = added.length > 0 || removed.length > 0;
  const changed = appsChanged || sector !== current.sector;

  async function save() {
    if (!current) return;
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      if (sector !== current.sector) {
        await api('/v1/company', { method: 'PATCH', body: { sector } });
        setCurrent({ ...current, sector });
      }
      if (appsChanged) {
        await api('/v1/subscription/modules', { method: 'PUT', body: { modules: [...picked] } });
      }
      await load();
      setSaved(true);
      await refresh();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>الأقسام والنشاط</h1>
          <p>اختر نشاطك لنقترح الأقسام المناسبة، ثم فعّل ما تحتاجه منها.</p>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {saved ? <Alert tone="info" title="حُفظت التغييرات." /> : null}
      {status !== 'trialing' ? (
        <Alert tone="info" title="الأقسام تحددها باقة اشتراكك.">
          لتغييرها <Link href="/help/tickets">افتح تذكرة دعم</Link>.
        </Alert>
      ) : !manage ? (
        <Alert tone="info" title="تغيير الأقسام لمن يملك صلاحية تعديل إعدادات الشركة." />
      ) : null}

      {editable ? (
        <section className="t-panel" aria-labelledby="h-industry">
          <div className="t-panel-h">
            <h2 id="h-industry">نشاط الشركة</h2>
            {industry ? <span className="t-badge is-info">{industry.name}</span> : null}
            {!industry && sector ? <span className="t-badge">{sector}</span> : null}
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm t-push"
              aria-expanded={choosing}
              onClick={() => setChoosing((v) => !v)}
            >
              {choosing ? 'إخفاء الأنشطة' : 'تغيير النشاط'}
            </button>
          </div>
          {choosing ? (
            <div className="t-panel-b">
              <IndustryPicker
                value={sector}
                disabled={busy}
                onPick={(i) => {
                  // Only adds: a running company never loses an app by naming its business.
                  setSector(i.key);
                  setPicked(new Set([...current.modules, ...presetOf(i)]));
                  setSaved(false);
                }}
              />
            </div>
          ) : null}
          {industry && preset && (industry.later.length > 0 || extra.length > 0) ? (
            <div className="t-panel-f">
              {industry.later.length > 0 ? (
                <span className="t-hint">
                  يناسب نشاطك وسيتاح لاحقًا: {names([...industry.later])}.
                </span>
              ) : null}
              {extra.length > 0 ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm t-push"
                  disabled={busy}
                  onClick={() => setPicked(new Set(preset))}
                >
                  الاكتفاء بأقسام هذا النشاط
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="t-panel" aria-labelledby="h-apps">
        <div className="t-panel-h">
          <h2 id="h-apps">الأقسام</h2>
        </div>
        <div className="t-panel-b">
          <AppPicker
            picked={picked}
            disabled={!editable || busy}
            onChange={(next) => {
              setPicked(next);
              setSaved(false);
            }}
          />
        </div>
        {editable ? (
          <div className={changed ? 't-panel-f t-savebar' : 't-panel-f'}>
            <div className="t-hint" role="status">
              {added.length > 0 ? <div>سيُفعّل: {names(added)}.</div> : null}
              {removed.length > 0 ? (
                <div>
                  سيُوقف: {names(removed)}. تختفي شاشاته وتبقى بياناته محفوظة لحين تفعيله من جديد.
                </div>
              ) : null}
              {!changed ? 'لا توجد تغييرات.' : null}
            </div>
            <button
              type="button"
              className="t-btn t-btn-primary t-push"
              onClick={save}
              disabled={busy || !changed}
            >
              حفظ
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}
