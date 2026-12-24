'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  addressBody,
  AddressFields,
  addressForm,
} from '../../../../components/e-invoicing/address-fields';
import { SectorField } from '../../../../components/apps/sector-field';
import { Alert, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { CompanyView } from '../../../../lib/types';
import { SupportAccessPanel } from '../../../../components/shell/support-access';
import { logoFromFile } from '../../../../components/print/logo';
import { tr, trx } from '../../../../lib/i18n';

const COUNTRY: Record<string, string> = { SA: 'السعودية', EG: 'مصر' };

export default function CompanyPage() {
  const { access, refresh } = useSession();
  const manage = can(access, 'company.settings.manage');
  const [company, setCompany] = useState<CompanyView | null>(null);
  const [form, setForm] = useState<CompanyView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const c = await api<CompanyView>('/v1/company');
      setCompany(c);
      setForm(c);
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!company || !form) return;
    const body: Record<string, unknown> = {};
    const nullable = (v: string | null) => (v && v.trim() ? v.trim() : null);
    if (form.legalName.trim() !== company.legalName) body.legalName = form.legalName.trim();
    if (nullable(form.tradeName) !== company.tradeName) body.tradeName = nullable(form.tradeName);
    if (nullable(form.vatNumber) !== company.vatNumber) body.vatNumber = nullable(form.vatNumber);
    if (nullable(form.crNumber) !== company.crNumber) body.crNumber = nullable(form.crNumber);
    if (nullable(form.sector) !== company.sector) body.sector = nullable(form.sector);
    if (form.defaultLocale !== company.defaultLocale) body.defaultLocale = form.defaultLocale;
    // A server that has not been redeployed yet does not send or take a logo.
    if (company.logo !== undefined && form.logo !== company.logo) body.logo = form.logo;
    if (company.street !== undefined) {
      for (const [k, v] of Object.entries(addressBody(addressForm(form)))) {
        if (v !== company[k as keyof CompanyView]) body[k] = v;
      }
    }
    if (Object.keys(body).length === 0) return;
    setBusy(true);
    setSaved(false);
    try {
      const next = await api<CompanyView>('/v1/company', { method: 'PATCH', body });
      setCompany(next);
      setForm(next);
      setError(null);
      setSaved(true);
      await refresh();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (!form) return error ? <Alert tone="bad" title={error} /> : <Loading />;
  const set = (patch: Partial<CompanyView>) => setForm((f) => (f ? { ...f, ...patch } : f));

  return (
    <>
      <div className="t-ph">
        <h1>{tr('بيانات الشركة')}</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {saved ? <Alert tone="info" title={tr('حُفظت التغييرات.')} /> : null}
      <section className="t-panel">
        <form onSubmit={save}>
          <div className="t-panel-b" style={{ display: 'grid', gap: 12, maxWidth: 560 }}>
            <Field
              label={tr('الاسم القانوني')}
              value={form.legalName}
              onChange={(e) => set({ legalName: e.target.value })}
              disabled={!manage}
              required
              minLength={2}
            />
            <Field
              label={tr('الاسم التجاري')}
              value={form.tradeName ?? ''}
              onChange={(e) => set({ tradeName: e.target.value })}
              disabled={!manage}
            />
            <Field
              label={tr('الرقم الضريبي')}
              value={form.vatNumber ?? ''}
              onChange={(e) => set({ vatNumber: e.target.value })}
              disabled={!manage}
              dir="ltr"
              inputMode="numeric"
            />
            <Field
              label={tr('السجل التجاري')}
              value={form.crNumber ?? ''}
              onChange={(e) => set({ crNumber: e.target.value })}
              disabled={!manage}
              dir="ltr"
              inputMode="numeric"
            />
            {form.logo === undefined ? null : (
              <div className="t-row" style={{ alignItems: 'center' }}>
                {form.logo ? (
                  <img
                    src={form.logo}
                    alt={tr('شعار الشركة')}
                    style={{ maxHeight: 56, maxWidth: 160 }}
                  />
                ) : null}
                {manage ? (
                  <>
                    <label className="t-btn t-btn-secondary">
                      {form.logo ? tr('تغيير الشعار') : tr('رفع شعار')}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="t-sr"
                        aria-label={tr('شعار الشركة على المطبوعات')}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (file) {
                            setSaved(false);
                            setError(null);
                            logoFromFile(file).then(
                              (logo) => set({ logo }),
                              (err) => setError(messageFor(err)),
                            );
                          }
                        }}
                      />
                    </label>
                    {form.logo ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost"
                        onClick={() => {
                          setSaved(false);
                          set({ logo: null });
                        }}
                      >
                        {tr('إزالة')}
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
            )}
            <SectorField
              value={form.sector ?? ''}
              onChange={(sector) => set({ sector })}
              disabled={!manage}
            />
            <p className="t-hint">
              {trx('أقسام النشاط تضبطها من {link}.', {
                link: <Link href="/settings/apps">{tr('الأقسام والنشاط')}</Link>,
              })}
            </p>
            {form.street === undefined ? null : (
              <AddressFields value={addressForm(form)} onChange={set} disabled={!manage} />
            )}
            <SelectField
              label={tr('لغة الواجهة الافتراضية')}
              value={form.defaultLocale}
              onChange={(e) => set({ defaultLocale: e.target.value as 'ar' | 'en' })}
              disabled={!manage}
            >
              <option value="ar">{tr('العربية')}</option>
              <option value="en">English</option>
            </SelectField>
            <dl
              style={{
                display: 'grid',
                gridTemplateColumns: 'auto 1fr',
                gap: '6px 16px',
                margin: 0,
              }}
            >
              <dt className="t-muted">{tr('الدولة')}</dt>
              <dd style={{ margin: 0 }}>{tr(COUNTRY[form.countryCode] ?? form.countryCode)}</dd>
              <dt className="t-muted">{tr('العملة الأساسية')}</dt>
              <dd style={{ margin: 0 }}>{form.baseCurrency}</dd>
              <dt className="t-muted">{tr('المنطقة الزمنية')}</dt>
              <dd style={{ margin: 0 }} dir="ltr">
                {form.timezone}
              </dd>
            </dl>
          </div>
          {manage ? (
            <div className="t-panel-f">
              <button type="submit" className="t-btn t-btn-primary" disabled={busy}>
                {tr('حفظ')}
              </button>
            </div>
          ) : null}
        </form>
      </section>
      {access.isOwner ? <SupportAccessPanel /> : null}
    </>
  );
}
