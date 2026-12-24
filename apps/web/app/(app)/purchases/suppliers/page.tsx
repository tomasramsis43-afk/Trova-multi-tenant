'use client';

import { useState } from 'react';
import { ImportLink } from '../../../../components/import/import-link';
import {
  DialogButtons,
  Pending,
  errorText,
  grid,
  useLoad,
} from '../../../../components/purchases/common';
import type { Supplier } from '../../../../components/purchases/types';
import { Alert, Dialog, Empty, Field, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { RatingDialog } from './rating-dialog';
import { tr } from '../../../../lib/i18n';

interface Form {
  id: string | null;
  code: string;
  nameAr: string;
  nameEn: string;
  vatNumber: string;
  email: string;
  phone: string;
  address: string;
  terms: string;
  isActive: boolean;
}

const EMPTY: Form = {
  id: null,
  code: '',
  nameAr: '',
  nameEn: '',
  vatNumber: '',
  email: '',
  phone: '',
  address: '',
  terms: '0',
  isActive: true,
};

export default function SuppliersPage() {
  const { access } = useSession();
  const [q, setQ] = useState('');
  const fetchRows = (offset = 0) => {
    const p = new URLSearchParams({ limit: '200' });
    if (q.trim()) p.set('q', q.trim());
    if (offset) p.set('offset', String(offset));
    return api<Supplier[]>(`/v1/purchases/suppliers?${p}`);
  };
  const { data, error, reload } = useLoad(() => fetchRows(), q);
  const older = useMore(data, fetchRows);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const manage = canCompany(access, 'purchases.suppliers.manage');
  const rates = canCompany(access, 'purchases.orders.view');
  const [rated, setRated] = useState<Supplier | null>(null);

  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const open = (f: Form) => {
    setForm(f);
    setFailed(null);
    setNotice(null);
  };

  const terms = Number(form?.terms);
  const valid =
    !!form &&
    /^[0-9A-Za-z._-]{1,40}$/.test(form.code.trim()) &&
    !!form.nameAr.trim() &&
    /^\d{1,3}$/.test(form.terms) &&
    terms <= 365 &&
    (!form.email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()));

  async function save() {
    if (!form) return;
    setBusy(true);
    setFailed(null);
    const fields = {
      nameAr: form.nameAr.trim(),
      // Left empty, the Arabic name stands for both.
      nameEn: form.nameEn.trim() || form.nameAr.trim(),
      vatNumber: form.vatNumber.trim() || null,
      email: form.email.trim() || null,
      phone: form.phone.trim() || null,
      address: form.address.trim() || null,
      paymentTermsDays: terms,
    };
    try {
      if (form.id) {
        // The code cannot change once made.
        await api(`/v1/purchases/suppliers/${form.id}`, {
          method: 'PATCH',
          body: { ...fields, isActive: form.isActive },
        });
      } else {
        await api('/v1/purchases/suppliers', {
          method: 'POST',
          body: { code: form.code.trim(), ...fields },
        });
      }
      setForm(null);
      setNotice(tr('حُفظ المورد.'));
      reload();
    } catch (err) {
      setFailed(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الموردون')}</h1>
          <p className="t-muted">
            {older.rows
              ? tr(
                  '{n}{value} موردًا',
                  { n: older.rows.length, value: older.hasMore ? '+' : '' },
                  older.rows.length === 1 ? 'one' : undefined,
                )
              : ' '}
          </p>
        </div>
        {manage ? (
          <div className="t-row t-push">
            <ImportLink kind="suppliers" />
            <button type="button" className="t-btn t-btn-primary" onClick={() => open(EMPTY)}>
              {tr('مورد جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {error && data ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <input
            type="search"
            className="t-input"
            aria-label={tr('بحث في الموردين')}
            placeholder={tr('بحث بالرمز أو الاسم أو الهاتف')}
            maxLength={100}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {!older.rows ? (
          error ? (
            <Pending error={error} retry={reload} />
          ) : (
            <Loading />
          )
        ) : older.rows.length === 0 ? (
          <Empty title={tr('لا يوجد موردون')} icon="info">
            {tr('أضف أول مورد لتسجيل فواتير الشراء.')}
          </Empty>
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرمز')}</th>
                  <th>{tr('الاسم')}</th>
                  <th>{tr('الرقم الضريبي')}</th>
                  <th>{tr('الهاتف')}</th>
                  <th className="n">{tr('مهلة السداد (يوم)')}</th>
                  <th>{tr('الحالة')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {older.rows.map((s) => (
                  <tr key={s.id}>
                    <td className="t-num">{s.code}</td>
                    <td>{s.nameAr}</td>
                    <td className="t-num">{s.vatNumber ?? ''}</td>
                    <td className="t-num" dir="ltr">
                      {s.phone ?? ''}
                    </td>
                    <td className="n t-num">{s.paymentTermsDays}</td>
                    <td>
                      <span className={`t-badge ${s.isActive ? 'is-ok' : 'is-bad'}`}>
                        {s.isActive ? tr('نشط') : tr('موقوف', undefined, 'record')}
                      </span>
                    </td>
                    <td>
                      {rates ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          aria-label={tr('تقييم {nameAr}', { nameAr: s.nameAr })}
                          onClick={() => setRated(s)}
                        >
                          {tr('تقييم', undefined, 'rating')}
                        </button>
                      ) : null}
                      {manage ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          aria-label={tr('تعديل {nameAr}', { nameAr: s.nameAr })}
                          onClick={() =>
                            open({
                              id: s.id,
                              code: s.code,
                              nameAr: s.nameAr,
                              nameEn: s.nameEn,
                              vatNumber: s.vatNumber ?? '',
                              email: s.email ?? '',
                              phone: s.phone ?? '',
                              address: s.address ?? '',
                              terms: String(s.paymentTermsDays),
                              isActive: s.isActive,
                            })
                          }
                        >
                          {tr('تعديل')}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
      {rated ? <RatingDialog supplier={rated} onClose={() => setRated(null)} /> : null}
      {form ? (
        <Dialog
          wide
          title={form.id ? tr('تعديل مورد') : tr('مورد جديد')}
          onClose={() => setForm(null)}
          footer={
            <DialogButtons onClose={() => setForm(null)} onSave={save} disabled={busy || !valid} />
          }
        >
          {failed ? <Alert tone="bad" title={failed} /> : null}
          <div style={grid}>
            <Field
              label={tr('الرمز')}
              dir="ltr"
              value={form.code}
              disabled={!!form.id}
              maxLength={40}
              onChange={(e) => set({ code: e.target.value })}
            />
            <Field
              label={tr('الاسم بالعربية')}
              value={form.nameAr}
              maxLength={200}
              onChange={(e) => set({ nameAr: e.target.value })}
            />
            <Field
              label={tr('الاسم بالإنجليزية')}
              hint={tr('اختياري')}
              dir="ltr"
              value={form.nameEn}
              maxLength={200}
              onChange={(e) => set({ nameEn: e.target.value })}
            />
            <Field
              label={tr('الرقم الضريبي')}
              dir="ltr"
              value={form.vatNumber}
              maxLength={40}
              onChange={(e) => set({ vatNumber: e.target.value })}
            />
            <Field
              label={tr('البريد الإلكتروني')}
              type="email"
              dir="ltr"
              value={form.email}
              onChange={(e) => set({ email: e.target.value })}
            />
            <Field
              label={tr('الهاتف')}
              dir="ltr"
              value={form.phone}
              maxLength={40}
              onChange={(e) => set({ phone: e.target.value })}
            />
            <Field
              label={tr('العنوان')}
              value={form.address}
              maxLength={500}
              onChange={(e) => set({ address: e.target.value })}
            />
            <Field
              label={tr('مهلة السداد بالأيام')}
              inputMode="numeric"
              dir="ltr"
              value={form.terms}
              onChange={(e) => set({ terms: e.target.value })}
            />
          </div>
          {form.id ? (
            <label className="t-check">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => set({ isActive: e.target.checked })}
              />{' '}
              {tr('المورد نشط')}
            </label>
          ) : null}
        </Dialog>
      ) : null}
    </>
  );
}
