'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import {
  COMPONENT,
  groupName,
  SCREENING,
  UNIT_STATUS,
  URGENCY,
  type DonorRow,
  type RequestRow,
  type Stock,
  type Unit,
} from '../../../../components/clinic/blood-data';
import { CLN, useClinicAccess } from '../../../../components/clinic/data';
import { Pending, StatusBadge, useLoad } from '../../../../components/purchases/common';
import { Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';

const UnitDialog = dynamic(
  () => import('../../../../components/clinic/blood-dialogs').then((m) => m.UnitDialog),
  { ssr: false },
);
const DonorDialog = dynamic(
  () => import('../../../../components/clinic/blood-dialogs').then((m) => m.DonorDialog),
  { ssr: false },
);

const TABS = { requests: 'الطلبات', stock: 'المخزون والوحدات', donors: 'المتبرعون' } as const;
type Tab = keyof typeof TABS;

/** The blood bank: requests, stock and units, donors. */
export default function BloodBankPage() {
  const { may } = useClinicAccess();
  const [tab, setTab] = useState<Tab>('requests');
  const bank = may('blood.manage');
  return (
    <>
      <div className="t-ph">
        <h1>{tr('بنك الدم')}</h1>
      </div>
      <div className="t-row" role="tablist" style={{ flexWrap: 'wrap', gap: 8 }}>
        {(Object.keys(TABS) as Tab[])
          .filter((k) => bank || k !== 'donors')
          .map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              className={`t-btn ${tab === k ? 't-btn-primary' : 't-btn-ghost'}`}
              onClick={() => setTab(k)}
            >
              {tr(TABS[k])}
            </button>
          ))}
      </div>
      {tab === 'requests' ? <Requests /> : null}
      {tab === 'stock' ? <StockTab bank={bank} /> : null}
      {tab === 'donors' ? <Donors /> : null}
    </>
  );
}

function Requests() {
  const [all, setAll] = useState(false);
  const list = useLoad(
    () => api<RequestRow[]>(`${CLN}/blood/requests${all ? '?all=true' : ''}`),
    String(all),
    CLINIC_ERRORS,
  );
  const rows = list.data;
  return (
    <>
      <SelectField
        label={tr('العرض')}
        value={all ? 'all' : 'open'}
        onChange={(e) => setAll(e.target.value === 'all')}
      >
        <option value="open">{tr('الطلبات الجارية')}</option>
        <option value="all">{tr('الكل')}</option>
      </SelectField>
      <p className="t-muted">{tr('يطلب الطبيب الدم من ملف المريض.')}</p>
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {rows.length ? (
            <ul className="t-rows">
              {rows.map((r) => (
                <li key={r.id}>
                  <span className="t-grow">
                    <Link href={`/clinic/blood-bank/requests/${r.id}`}>
                      <bdi dir="ltr">{r.number}</bdi> · <bdi>{r.patient}</bdi> ·{' '}
                      {tr(COMPONENT[r.component])} × {r.units}
                    </Link>
                    <small>
                      <bdi dir="ltr">{r.fileNo}</bdi> · <bdi dir="ltr">{formatDateTime(r.at)}</bdi>{' '}
                      · {tr('محجوز {r} · مصروف {i}', { r: r.reserved, i: r.issued })}
                      {r.cancelled ? ` · ${tr('ملغى')}` : ''}
                    </small>
                  </span>
                  {r.pending ? <span className="t-badge is-bad">{tr('التوافق معلّق')}</span> : null}
                  <span className={`t-badge ${r.urgency === 'routine' ? '' : 'is-bad'}`}>
                    {tr(URGENCY[r.urgency])}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={tr('لا توجد طلبات')} icon="info" />
          )}
        </section>
      )}
    </>
  );
}

function StockTab({ bank }: { bank: boolean }) {
  const { writable } = useClinicAccess();
  const stock = useLoad(() => api<Stock>(`${CLN}/blood/stock`), '', CLINIC_ERRORS);
  const [status, setStatus] = useState('stock');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const units = useLoad(
    () =>
      bank
        ? api<Unit[]>(
            `${CLN}/blood/units?${new URLSearchParams({
              ...(status ? { status } : {}),
              ...(q.trim() ? { q: q.trim() } : {}),
            })}`,
          )
        : Promise.resolve([]),
    `${bank}:${status}:${q}`,
    CLINIC_ERRORS,
  );
  const s = stock.data;
  return (
    <>
      {!s ? (
        <Pending error={stock.error} retry={stock.reload} />
      ) : (
        <section className="t-panel" aria-labelledby="h-stock">
          <div className="t-panel-h">
            <h2 id="h-stock">{tr('المتاح حسب الفصيلة والمكوّن')}</h2>
          </div>
          {s.rows.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('المكوّن')}</th>
                    <th>{tr('الفصيلة')}</th>
                    <th>{tr('متاح')}</th>
                    <th>{tr('محجوز')}</th>
                    <th>{tr('تنتهي خلال 7 أيام')}</th>
                  </tr>
                </thead>
                <tbody>
                  {s.rows.map((r) => (
                    <tr key={`${r.component}${groupName(r)}`}>
                      <td data-label={tr('المكوّن')} className="c-title">
                        {tr(COMPONENT[r.component])}
                      </td>
                      <td data-label={tr('الفصيلة')}>
                        <bdi dir="ltr">{groupName(r)}</bdi>
                      </td>
                      <td data-label={tr('متاح')}>{r.available}</td>
                      <td data-label={tr('محجوز')}>{r.reserved}</td>
                      <td data-label={tr('تنتهي خلال 7 أيام')}>{r.expiring}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد وحدات متاحة')} icon="info" />
          )}
          {s.unscreened || s.discard ? (
            <div className="t-panel-b">
              {tr('بانتظار الفحص: {u} · تنتظر الإتلاف (إيجابية أو منتهية): {d}', {
                u: s.unscreened,
                d: s.discard,
              })}
            </div>
          ) : null}
        </section>
      )}
      {bank ? (
        <>
          <div className="t-row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'end' }}>
            <SelectField
              label={tr('حالة الوحدة')}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              {Object.entries(UNIT_STATUS).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v.text)}
                </option>
              ))}
              <option value="">{tr('الكل')}</option>
            </SelectField>
            <Field
              label={tr('بحث برقم الوحدة')}
              value={q}
              dir="ltr"
              onChange={(e) => setQ(e.target.value)}
            />
            {writable ? (
              <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
                {tr('إضافة وحدة دم')}
              </button>
            ) : null}
          </div>
          {!units.data ? (
            <Pending error={units.error} retry={units.reload} />
          ) : (
            <section className="t-panel">
              {units.data.length ? (
                <ul className="t-rows">
                  {units.data.map((u) => (
                    <li key={u.id}>
                      <span className="t-grow">
                        <Link href={`/clinic/blood-bank/units/${u.id}`}>
                          <bdi dir="ltr">{u.unitNo}</bdi> · {tr(COMPONENT[u.component])} ·{' '}
                          <bdi dir="ltr">{groupName(u)}</bdi>
                        </Link>
                        <small>
                          {u.place} · {tr('تنتهي')} <bdi dir="ltr">{formatDate(u.expiresOn)}</bdi>
                          {u.expired ? ` · ${tr('منتهية الصلاحية')}` : ''}
                        </small>
                      </span>
                      <StatusBadge status={u.screening} of={SCREENING} />
                      {u.barred ? (
                        <span className="t-badge is-bad">{tr('فحص إيجابي لدى المتبرع')}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title={tr('لا توجد وحدات')} icon="info" />
              )}
            </section>
          )}
        </>
      ) : null}
      {adding ? (
        <UnitDialog
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            stock.reload();
            units.reload();
          }}
        />
      ) : null}
    </>
  );
}

function Donors() {
  const { writable } = useClinicAccess();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const list = useLoad(
    () =>
      api<DonorRow[]>(`${CLN}/blood/donors${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
    q,
    CLINIC_ERRORS,
  );
  return (
    <>
      <div className="t-row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'end' }}>
        <Field
          label={tr('بحث بالاسم أو الجوال أو الهوية')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {writable ? (
          <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
            {tr('متبرع جديد')}
          </button>
        ) : null}
      </div>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {list.data.length ? (
            <ul className="t-rows">
              {list.data.map((d) => (
                <li key={d.id}>
                  <span className="t-grow">
                    <Link href={`/clinic/blood-bank/donors/${d.id}`}>
                      <bdi dir="ltr">{d.number}</bdi> · <bdi>{d.name}</bdi>
                    </Link>
                    <small>
                      <bdi dir="ltr">{d.phone}</bdi>
                      {d.lastDonation ? (
                        <>
                          {' '}
                          · {tr('آخر تبرع')} <bdi dir="ltr">{formatDate(d.lastDonation)}</bdi>
                        </>
                      ) : null}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={tr('لا يوجد متبرعون')} icon="info" />
          )}
        </section>
      )}
      {adding ? (
        <DonorDialog
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}
