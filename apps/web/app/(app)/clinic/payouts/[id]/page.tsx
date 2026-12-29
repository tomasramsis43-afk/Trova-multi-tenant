'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useClinicAccess } from '../../../../../components/clinic/data';
import {
  ENTRY,
  money,
  PAY,
  type Statement,
  type StatementItem,
} from '../../../../../components/clinic/payout-data';
import {
  EntryDialog,
  ReverseDialog,
  SettlementDialog,
  type EntryKind,
} from '../../../../../components/clinic/payout-dialogs';
import { StatementPaper } from '../../../../../components/clinic/payout-paper';
import { PayoutPreview } from '../../../../../components/clinic/payout-preview';
import { PayoutRules } from '../../../../../components/clinic/payout-rules';
import { grid, Pending, useLoad } from '../../../../../components/purchases/common';
import { Empty, Field } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { toCsv } from '../../../../../lib/export';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { PAYOUT_ERRORS } from '../../../../../lib/messages/clinic';

const TABS = [
  ['statement', 'كشف الحساب'],
  ['next', 'التسوية القادمة'],
  ['rules', 'القواعد'],
] as const;

export default function DoctorPayoutsPage() {
  const { id } = useParams<{ id: string }>();
  const { writable } = useClinicAccess();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('statement');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const query = new URLSearchParams({
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  }).toString();
  const loaded = useLoad(
    async () => ({ query, data: await api<Statement>(`${PAY}/${id}${query ? `?${query}` : ''}`) }),
    `${id}?${query}`,
    PAYOUT_ERRORS,
  );
  const [adding, setAdding] = useState<EntryKind | null>(null);
  const [reversing, setReversing] = useState<StatementItem | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const s = loaded.data?.data;
  if (!s) return <Pending error={loaded.error} retry={loaded.reload} />;
  const manage = s.accounts !== null && writable;
  const newest = s.items
    .filter((i) => i.type === 'settlement' && !i.reversed)
    .reduce((max, i) => Math.max(max, i.number!), 0);

  function done() {
    setAdding(null);
    setReversing(null);
    loaded.reload();
  }

  function download() {
    const csv = toCsv(
      [tr('التاريخ'), tr('البيان'), tr('ملاحظة'), tr('المبلغ'), tr('الرصيد')],
      s!.items
        .filter((i) => !i.reversed)
        .map((i) => [i.date, tr(ENTRY[i.type]), i.note, i.amount, i.balance]),
    );
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'doctor-statement.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const kinds: EntryKind[] = ['bonus', 'deduction'];
  // A payment never exceeds what is owed.
  if (Number(s.balance) > 0) kinds.unshift('payment');
  if (!s.opened && !s.settledUntil) kinds.push('opening');

  return (
    <>
      <div className="t-ph">
        <h1>{s.doctor.name}</h1>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-ghost" href="/clinic/payouts">
            {tr('كل الأطباء')}
          </Link>
        </div>
      </div>
      <p>
        {tr('الرصيد المستحق')}:{' '}
        <b>
          <bdi dir="ltr">{money(s.balance)}</bdi>
        </b>
      </p>
      <div className="t-seg" role="group" aria-label={tr('أقسام مستحقات الطبيب')}>
        {TABS.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>
            {tr(label)}
          </button>
        ))}
      </div>
      {tab === 'next' ? (
        <PayoutPreview statement={s} writable={writable} onSettled={loaded.reload} />
      ) : tab === 'rules' ? (
        <PayoutRules doctorId={id} manage={manage} />
      ) : (
        <section className="t-panel">
          <div className="t-panel-b" style={grid}>
            <Field
              label={tr('من')}
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <Field
              label={tr('إلى')}
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          <div className="t-panel-b t-row">
            {manage
              ? kinds.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="t-btn t-btn-secondary"
                    onClick={() => setAdding(k)}
                  >
                    {tr(ENTRY[k])}
                  </button>
                ))
              : null}
            <button type="button" className="t-btn t-btn-ghost t-push" onClick={download}>
              {tr('تنزيل CSV')}
            </button>
            <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
              {tr('طباعة')}
            </button>
          </div>
          {from ? (
            <p className="t-panel-b">
              {tr('رصيد سابق')}: <bdi dir="ltr">{money(s.brought)}</bdi>
            </p>
          ) : null}
          {!s.items.length ? (
            <Empty title={tr('لا توجد حركات في هذه الفترة')} icon="info" />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('التاريخ')}</th>
                    <th>{tr('البيان')}</th>
                    <th>{tr('المبلغ')}</th>
                    <th>{tr('الرصيد')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {s.items.map((i) => (
                    <tr key={i.id}>
                      <td data-label={tr('التاريخ')}>
                        <bdi>{formatDate(i.date)}</bdi>
                      </td>
                      <td data-label={tr('البيان')} className="c-title">
                        {tr(ENTRY[i.type])}
                        {i.number ? (
                          <>
                            {' '}
                            <bdi>{i.number}</bdi>
                          </>
                        ) : null}
                        {i.note ? <span className="t-muted"> · {i.note}</span> : null}
                        {i.reversed ? (
                          <span className="t-badge is-bad" title={i.reason ?? undefined}>
                            {tr('ملغاة')}
                          </span>
                        ) : null}
                      </td>
                      <td data-label={tr('المبلغ')}>
                        <bdi dir="ltr">{money(i.amount)}</bdi>
                      </td>
                      <td data-label={tr('الرصيد')}>
                        <bdi dir="ltr">{money(i.balance)}</bdi>
                      </td>
                      <td>
                        {i.type === 'settlement' ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setOpened(i.id)}
                          >
                            {tr('البنود')}
                          </button>
                        ) : null}
                        {manage &&
                        !i.reversed &&
                        (i.type !== 'settlement' || i.number === newest) ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setReversing(i)}
                          >
                            {tr('إلغاء')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {/* One paper at a time: an open settlement prints itself. */}
          {opened ? null : <StatementPaper statement={s} from={from} />}
        </section>
      )}
      {adding ? (
        <EntryDialog statement={s} kind={adding} onClose={() => setAdding(null)} onDone={done} />
      ) : null}
      {reversing ? (
        <ReverseDialog item={reversing} onClose={() => setReversing(null)} onDone={done} />
      ) : null}
      {opened ? <SettlementDialog id={opened} onClose={() => setOpened(null)} /> : null}
    </>
  );
}
