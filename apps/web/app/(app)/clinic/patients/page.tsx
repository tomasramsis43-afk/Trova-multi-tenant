'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ageOf, CLN, useClinicAccess, type PatientRow } from '../../../../components/clinic/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { today } from '../../../../lib/ledger';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';
import { tr } from '../../../../lib/i18n';

const PatientDialog = dynamic(
  () => import('../../../../components/clinic/patient-dialog').then((m) => m.PatientDialog),
  { ssr: false },
);

export default function ClinicPatientsPage() {
  const router = useRouter();
  const { may, writable } = useClinicAccess();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const query = new URLSearchParams({ limit: '100', ...(search ? { q: search } : {}) }).toString();
  const list = useLoad(
    async () => ({
      query,
      ...(await api<{ total: number; rows: PatientRow[] }>(`${CLN}/patients?${query}`)),
    }),
    query,
    CLINIC_ERRORS,
  );
  const [adding, setAdding] = useState(false);
  const data = list.data?.query === query ? list.data : null;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('المرضى')}</h1>
          {data ? <p className="t-muted">{tr('عدد الملفات: {n}', { n: data.total })}</p> : null}
        </div>
        {may('patients.manage') && writable ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
              {tr('مريض جديد')}
            </button>
          </div>
        ) : null}
      </div>
      <input
        className="t-input"
        style={{ maxWidth: 360 }}
        type="search"
        aria-label={tr('بحث')}
        placeholder={tr('الاسم أو الجوال أو رقم الملف')}
        maxLength={100}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {list.error && data ? <Alert tone="bad" title={list.error} /> : null}
      {!data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {data.rows.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('رقم الملف')}</th>
                    <th>{tr('المريض')}</th>
                    <th>{tr('الجوال')}</th>
                    <th>{tr('العمر')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((p) => (
                    <tr key={p.id}>
                      <td data-label={tr('رقم الملف')}>{p.fileNo}</td>
                      <td data-label={tr('المريض')} className="c-title">
                        <Link href={`/clinic/patients/${p.id}`}>{p.name}</Link>
                      </td>
                      <td data-label={tr('الجوال')} dir="ltr">
                        {p.phone ?? ''}
                      </td>
                      <td data-label={tr('العمر')}>{ageOf(p.birthDate, today()) ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title={search ? tr('لا يوجد مريض مطابق') : tr('لا توجد ملفات مرضى بعد')}
              icon="info"
            />
          )}
        </section>
      )}
      {adding ? (
        <PatientDialog
          onClose={() => setAdding(false)}
          onSaved={(id) => router.push(`/clinic/patients/${id}`)}
        />
      ) : null}
    </>
  );
}
