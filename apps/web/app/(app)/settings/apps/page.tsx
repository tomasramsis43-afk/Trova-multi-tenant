'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AppPicker } from '../../../../components/apps/app-picker';
import { IndustryPicker } from '../../../../components/apps/industry-picker';
import { Alert, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { appName, industryOf, offeredTo, presetOf, READY } from '../../../../lib/apps';
import { messageFor } from '../../../../lib/errors';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { CompanyView, SubscriptionView } from '../../../../lib/types';
import { tr, trx } from '../../../../lib/i18n';

const names = (keys: string[]) => keys.map((k) => tr(appName(k))).join(tr('، '));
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
          <h1>{tr('الأقسام والنشاط')}</h1>
          <p>{tr('اختر نشاطك لنقترح الأقسام المناسبة، ثم فعّل ما تحتاجه منها.')}</p>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {saved ? <Alert tone="info" title={tr('حُفظت التغييرات.')} /> : null}
      {status !== 'trialing' ? (
        <Alert tone="info" title={tr('الأقسام تحددها باقة اشتراكك.')}>
          {trx('لتغييرها {link}.', {
            link: <Link href="/help/tickets">{tr('افتح تذكرة دعم')}</Link>,
          })}
        </Alert>
      ) : !manage ? (
        <Alert tone="info" title={tr('تغيير الأقسام لمن يملك صلاحية تعديل إعدادات الشركة.')} />
      ) : null}

      {editable ? (
        <section className="t-panel" aria-labelledby="h-industry">
          <div className="t-panel-h">
            <h2 id="h-industry">{tr('نشاط الشركة')}</h2>
            {industry ? <span className="t-badge is-info">{tr(industry.name)}</span> : null}
            {!industry && sector ? <span className="t-badge">{sector}</span> : null}
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm t-push"
              aria-expanded={choosing}
              onClick={() => setChoosing((v) => !v)}
            >
              {choosing ? tr('إخفاء الأنشطة') : tr('تغيير النشاط')}
            </button>
          </div>
          {choosing ? (
            <div className="t-panel-b">
              <IndustryPicker
                value={sector}
                disabled={busy}
                onPick={(i) => {
                  // The new business's apps. What the company had and they leave out stays
                  // listed, and the bar below names it before anything is saved.
                  setSector(i.key);
                  setPicked(presetOf(i));
                  setSaved(false);
                }}
              />
            </div>
          ) : null}
          {industry && preset && (industry.later.length > 0 || extra.length > 0) ? (
            <div className="t-panel-f">
              {industry.later.length > 0 ? (
                <span className="t-hint">
                  {tr('يناسب نشاطك وسيتاح لاحقًا: {names}.', { names: names([...industry.later]) })}
                </span>
              ) : null}
              {extra.length > 0 ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm t-push"
                  disabled={busy}
                  onClick={() => setPicked(new Set(preset))}
                >
                  {tr('الاكتفاء بأقسام هذا النشاط')}
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="t-panel" aria-labelledby="h-apps">
        <div className="t-panel-h">
          <h2 id="h-apps">{tr('الأقسام')}</h2>
        </div>
        <div className="t-panel-b">
          <AppPicker
            picked={picked}
            offered={offeredTo(industry, current.modules)}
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
              {added.length > 0 ? (
                <div>{tr('سيُفعّل: {names}.', { names: names(added) })}</div>
              ) : null}
              {removed.length > 0 ? (
                <div>
                  {tr('سيُوقف: {names}. تختفي شاشاته وتبقى بياناته محفوظة لحين تفعيله من جديد.', {
                    names: names(removed),
                  })}
                </div>
              ) : null}
              {!changed ? tr('لا توجد تغييرات.') : null}
            </div>
            <button
              type="button"
              className="t-btn t-btn-primary t-push"
              onClick={save}
              disabled={busy || !changed}
            >
              {tr('حفظ')}
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}
