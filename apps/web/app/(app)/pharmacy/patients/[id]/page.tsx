'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { PHARM, shortQty } from '../../../../../components/pharmacy/data';
import { Warnings, type Warning } from '../../../../../components/pharmacy/interactions';
import { PatientDialog, type Patient } from '../../../../../components/pharmacy/patient-dialog';
import { errorText, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert, Empty } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { latin } from '../../../../../components/inventory/common';
import { PHARMACY_ERRORS } from '../../../../../lib/messages/pharmacy';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

interface Profile extends Patient {
  history: {
    date: string;
    invoiceId: string;
    number: string | null;
    itemId: string;
    medicine: string;
    qty: string;
  }[];
  refills: {
    itemId: string;
    medicine: string;
    days: number;
    lastDispensed: string | null;
    dueOn: string;
    daysLeft: number;
  }[];
  warnings: Warning[];
}

export default function PatientPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const manage = can(access, 'pharmacy.patients.manage') && access.subscription.writable;
  const load = useLoad(() => api<Profile>(`${PHARM}/patients/${id}`), id, PHARMACY_ERRORS);
  const [editing, setEditing] = useState(false);
  const [days, setDays] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const p = load.data;
  if (!p) return <Pending error={load.error} retry={load.reload} />;

  async function run(work: () => Promise<unknown>, after = () => load.reload()) {
    setError(null);
    try {
      await work();
      after();
    } catch (err) {
      setError(errorText(err, PHARMACY_ERRORS));
    }
  }
  const setRefill = (itemId: string) => {
    const n = Number(latin(days[itemId] ?? '30'));
    if (!Number.isInteger(n) || n < 1 || n > 365)
      return setError(tr('اكتب عدد الأيام من 1 إلى 365.'));
    void run(() =>
      api(`${PHARM}/patients/${id}/refills/${itemId}`, { method: 'PUT', body: { days: n } }),
    );
  };
  // Each medicine once, the latest dispensing first.
  const medicines = [...new Map(p.history.map((h) => [h.itemId, h.medicine]))];
  const regular = new Set(p.refills.map((r) => r.itemId));

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{p.name}</h1>
          <p className="t-muted">
            <bdi dir="ltr">{p.phone}</bdi>
            {p.notes ? <> · {p.notes}</> : null}
          </p>
        </div>
        <div className="t-row t-push">
          <Link href="/pharmacy/patients" className="t-btn t-btn-ghost">
            {tr('الملفات')}
          </Link>
          {manage ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setEditing(true)}
              >
                {tr('تعديل')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                onClick={() => {
                  if (window.confirm(tr('حذف ملف المريض؟ الفواتير تبقى كما هي.'))) {
                    void run(
                      () => api(`${PHARM}/patients/${id}`, { method: 'DELETE' }),
                      () => router.push('/pharmacy/patients'),
                    );
                  }
                }}
              >
                {tr('حذف')}
              </button>
            </>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {p.allergies ? <Alert tone="bad" title={`${tr('الحساسية')}: ${p.allergies}`} /> : null}
      {p.chronic ? <Alert tone="warn" title={`${tr('أمراض مزمنة')}: ${p.chronic}`} /> : null}
      <Warnings list={p.warnings} />

      <section className="t-panel" aria-labelledby="h-refills">
        <div className="t-panel-h">
          <h2 id="h-refills">{tr('الأدوية المنتظمة وإعادة الصرف')}</h2>
        </div>
        <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
          {p.refills.map((r) => (
            <div key={r.itemId} className="t-row">
              <b>{r.medicine}</b>
              <span className="t-muted">
                {tr('كل {n} يوم', { n: r.days })} ·{' '}
                {r.lastDispensed
                  ? tr('آخر صرف {date}', { date: formatDate(r.lastDispensed) })
                  : tr('لم يُصرف بعد')}
              </span>
              <span
                className={`t-badge t-push ${r.daysLeft < 0 ? 'is-bad' : r.daysLeft <= 7 ? 'is-warn' : 'is-ok'}`}
              >
                {tr('الموعد {date}', { date: formatDate(r.dueOn) })}
              </span>
              {manage ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  onClick={() =>
                    void run(() =>
                      api(`${PHARM}/patients/${id}/refills/${r.itemId}`, { method: 'DELETE' }),
                    )
                  }
                >
                  {tr('إيقاف التذكير')}
                </button>
              ) : null}
            </div>
          ))}
          {manage
            ? medicines
                .filter(([itemId]) => !regular.has(itemId))
                .map(([itemId, name]) => (
                  <div key={itemId} className="t-row">
                    <span>{name}</span>
                    <input
                      className="t-input t-num t-push"
                      style={{ maxWidth: 80 }}
                      inputMode="numeric"
                      aria-label={tr('مدة {name} بالأيام', { name })}
                      value={days[itemId] ?? '30'}
                      onChange={(e) => setDays({ ...days, [itemId]: e.target.value })}
                    />
                    <button
                      type="button"
                      className="t-btn t-btn-secondary t-btn-sm"
                      onClick={() => setRefill(itemId)}
                    >
                      {tr('تذكير بإعادة الصرف')}
                    </button>
                  </div>
                ))
            : null}
          {!p.refills.length && !medicines.length ? (
            <p className="t-muted">{tr('تظهر الأدوية هنا بعد أول بيع برقم جوال المريض.')}</p>
          ) : null}
        </div>
      </section>

      <section className="t-panel" aria-labelledby="h-history">
        <div className="t-panel-h">
          <h2 id="h-history">{tr('سجل الصرف')}</h2>
        </div>
        {p.history.length ? (
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('الدواء')}</th>
                  <th>{tr('الكمية')}</th>
                  <th>{tr('الفاتورة')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {p.history.map((h) => (
                  <tr key={`${h.invoiceId} ${h.itemId}`}>
                    <td data-label={tr('التاريخ')} className="t-num">
                      {formatDate(h.date)}
                    </td>
                    <td data-label={tr('الدواء')} className="c-title">
                      {h.medicine}
                    </td>
                    <td data-label={tr('الكمية')} className="t-num">
                      {shortQty(h.qty)}
                    </td>
                    <td data-label={tr('الفاتورة')}>
                      <bdi>{h.number}</bdi>
                    </td>
                    {manage ? (
                      <td>
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => {
                            if (window.confirm(tr('إزالة الفاتورة من هذا الملف؟'))) {
                              void run(() =>
                                api(`${PHARM}/patients/${id}/sales/${h.invoiceId}`, {
                                  method: 'DELETE',
                                }),
                              );
                            }
                          }}
                        >
                          {tr('ليست له')}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={tr('لا يوجد صرف مسجل')} />
        )}
      </section>
      {editing ? (
        <PatientDialog
          patient={p}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            load.reload();
          }}
        />
      ) : null}
    </>
  );
}
