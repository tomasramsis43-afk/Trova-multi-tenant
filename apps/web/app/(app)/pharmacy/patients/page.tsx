'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { PHARM } from '../../../../components/pharmacy/data';
import { PatientDialog, type Patient } from '../../../../components/pharmacy/patient-dialog';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { PHARMACY_ERRORS } from '../../../../lib/messages/pharmacy';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Refill {
  patientId: string;
  patient: string;
  phone: string;
  itemId: string;
  medicine: string;
  dueOn: string;
  daysLeft: number;
}

export default function PatientsPage() {
  const router = useRouter();
  const { access } = useSession();
  const manage = can(access, 'pharmacy.patients.manage') && access.subscription.writable;
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const due = useLoad(() => api<Refill[]>(`${PHARM}/refills`), '', PHARMACY_ERRORS);
  const list = useLoad(
    () => api<Patient[]>(`${PHARM}/patients${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    q,
    PHARMACY_ERRORS,
  );
  // wa.me wants the country code; a local number is opened as typed by the phone's own dialler.
  const tel = (p: string) => `tel:${p}`;

  return (
    <>
      <div className="t-ph">
        <h1>{tr('ملفات المرضى')}</h1>
        {manage ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setAdding(true)}
          >
            {tr('ملف مريض جديد')}
          </button>
        ) : null}
      </div>
      <section className="t-panel" aria-labelledby="h-due">
        <div className="t-panel-h">
          <h2 id="h-due">{tr('إعادة صرف مستحقة خلال أسبوع')}</h2>
        </div>
        {!due.data ? (
          <Pending error={due.error} retry={due.reload} />
        ) : due.data.length ? (
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('المريض')}</th>
                  <th>{tr('الدواء')}</th>
                  <th>{tr('موعد الصرف')}</th>
                  <th>{tr('الجوال')}</th>
                </tr>
              </thead>
              <tbody>
                {due.data.map((r) => (
                  <tr key={`${r.patientId} ${r.itemId}`}>
                    <td data-label={tr('المريض')} className="c-title">
                      <Link href={`/pharmacy/patients/${r.patientId}`}>{r.patient}</Link>
                    </td>
                    <td data-label={tr('الدواء')}>{r.medicine}</td>
                    <td data-label={tr('موعد الصرف')}>
                      <span className="t-num">{formatDate(r.dueOn)}</span>{' '}
                      <span className={`t-badge ${r.daysLeft < 0 ? 'is-bad' : 'is-warn'}`}>
                        {r.daysLeft < 0
                          ? tr('متأخر {n} يوم', { n: -r.daysLeft })
                          : tr('بعد {n} يوم', { n: r.daysLeft })}
                      </span>
                    </td>
                    <td data-label={tr('الجوال')}>
                      <a href={tel(r.phone)} dir="ltr">
                        {r.phone}
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={tr('لا توجد مواعيد إعادة صرف قريبة')} />
        )}
      </section>
      <section className="t-panel" aria-labelledby="h-files">
        <div className="t-panel-h">
          <h2 id="h-files">{tr('الملفات')}</h2>
          <input
            type="search"
            className="t-input t-push"
            aria-label={tr('ابحث بالاسم أو الجوال')}
            placeholder={tr('ابحث بالاسم أو الجوال')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {!list.data ? (
          <Pending error={list.error} retry={list.reload} />
        ) : list.data.length ? (
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('المريض')}</th>
                  <th>{tr('الجوال')}</th>
                  <th>{tr('أمراض مزمنة')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((p) => (
                  <tr key={p.id}>
                    <td data-label={tr('المريض')} className="c-title">
                      <Link href={`/pharmacy/patients/${p.id}`}>{p.name}</Link>
                    </td>
                    <td data-label={tr('الجوال')} dir="ltr">
                      {p.phone}
                    </td>
                    <td data-label={tr('أمراض مزمنة')}>{p.chronic}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={tr('لا توجد ملفات بعد')} />
        )}
      </section>
      {adding ? (
        <PatientDialog
          onClose={() => setAdding(false)}
          onSaved={(id) => router.push(`/pharmacy/patients/${id}`)}
        />
      ) : null}
    </>
  );
}
