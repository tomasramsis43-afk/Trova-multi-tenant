'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CLN, useClinicAccess } from '../../../../components/clinic/data';
import {
  CHECK,
  DEVICE_STATUS,
  type Device,
  type DueList,
} from '../../../../components/clinic/equipment-data';
import { Pending, StatusBadge, useLoad } from '../../../../components/purchases/common';
import { Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';

const DeviceDialog = dynamic(
  () => import('../../../../components/clinic/device-dialog').then((m) => m.DeviceDialog),
  { ssr: false },
);

/** The medical equipment register, with what is due and what is not working first. */
export default function EquipmentPage() {
  const { may, writable } = useClinicAccess();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [retired, setRetired] = useState(false);
  const [adding, setAdding] = useState(false);
  const params = new URLSearchParams();
  if (q.trim()) params.set('q', q.trim());
  if (retired) params.set('retired', 'true');
  const query = params.toString();
  const due = useLoad(() => api<DueList>(`${CLN}/devices-due`), '', CLINIC_ERRORS);
  const list = useLoad(
    () => api<{ today: string; devices: Device[] }>(`${CLN}/devices?${query}`),
    query,
    CLINIC_ERRORS,
  );
  const devices = list.data?.devices;
  const owed = due.data;

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الأجهزة الطبية')}</h1>
        {writable && may('equipment.manage') ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setAdding(true)}
          >
            {tr('إضافة جهاز')}
          </button>
        ) : null}
      </div>
      {owed && (owed.checks?.length || owed.down?.length) ? (
        <section className="t-panel" aria-labelledby="h-due">
          <div className="t-panel-h">
            <h2 id="h-due">{tr('المتأخر والمستحق')}</h2>
          </div>
          <ul className="t-rows">
            {owed.down.map((d) => (
              <li key={d.id}>
                <span className="t-grow">
                  <Link href={`/clinic/equipment/${d.id}`}>
                    <b>{d.name}</b>
                  </Link>
                  <small>
                    <bdi dir="ltr">{d.code}</bdi>
                    {d.place ? ` · ${d.place}` : ''}
                  </small>
                </span>
                <StatusBadge status={d.status} of={DEVICE_STATUS} />
              </li>
            ))}
            {owed.checks.map((c) => (
              <li key={`${c.device.id}-${c.kind}`}>
                <span className="t-grow">
                  <Link href={`/clinic/equipment/${c.device.id}`}>
                    <b>{c.device.name}</b>
                  </Link>
                  <small>
                    {tr(CHECK[c.kind])} · <bdi dir="ltr">{formatDate(c.nextDue)}</bdi>
                  </small>
                </span>
                <span className={`t-badge ${c.overdue ? 'is-bad' : 'is-warn'}`}>
                  {c.overdue ? tr('متأخر') : tr('مستحق قريبًا')}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="t-row" style={{ flexWrap: 'wrap', alignItems: 'end', marginTop: 12 }}>
        <Field
          label={tr('بحث بالاسم أو الرمز أو الرقم التسلسلي')}
          value={q}
          maxLength={100}
          onChange={(e) => setQ(e.target.value)}
        />
        <label className="t-row">
          <input type="checkbox" checked={retired} onChange={(e) => setRetired(e.target.checked)} />
          {tr('مع الأجهزة الخارجة من الخدمة')}
        </label>
      </div>
      {!devices ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {devices.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الجهاز')}</th>
                    <th>{tr('الرمز')}</th>
                    <th>{tr('المكان')}</th>
                    <th>{tr('الفحص القادم')}</th>
                    <th>{tr('الحالة')}</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map((d) => (
                    <tr key={d.id}>
                      <td data-label={tr('الجهاز')} className="c-title">
                        <Link href={`/clinic/equipment/${d.id}`}>{d.name}</Link>
                      </td>
                      <td data-label={tr('الرمز')}>
                        <bdi dir="ltr">{d.code}</bdi>
                      </td>
                      <td data-label={tr('المكان')}>
                        {[d.branch, d.place].filter(Boolean).join(' · ')}
                      </td>
                      <td data-label={tr('الفحص القادم')}>
                        {d.plans[0] ? (
                          <>
                            {tr(CHECK[d.plans[0].kind])}{' '}
                            <bdi dir="ltr">{formatDate(d.plans[0].nextDue)}</bdi>
                          </>
                        ) : null}
                      </td>
                      <td data-label={tr('الحالة')}>
                        <StatusBadge status={d.status} of={DEVICE_STATUS} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد أجهزة')} icon="info" />
          )}
        </section>
      )}
      {adding ? (
        <DeviceDialog
          onClose={() => setAdding(false)}
          onSaved={(id) => router.push(`/clinic/equipment/${id}`)}
        />
      ) : null}
    </>
  );
}
