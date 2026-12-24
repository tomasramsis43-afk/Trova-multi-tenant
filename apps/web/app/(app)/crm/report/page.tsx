'use client';

import { useState } from 'react';
import { SOURCE } from '../../../../components/crm/data';
import { Pending, money, useLoad } from '../../../../components/purchases/common';
import { Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { useSession } from '../../../../lib/session';

interface Group {
  won: number;
  lost: number;
  wonValue: string;
  lostValue: string;
  rate: number | null;
}
interface Report {
  total: Group;
  owners: (Group & { ownerId: string | null; email: string | null })[];
  sources: (Group & { source: keyof typeof SOURCE | null })[];
}

export default function WinRatePage() {
  const currency = useSession().access.company.baseCurrency;
  const [from, setFrom] = useState(`${today().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today());
  const ready = !!from && !!to && from <= to;
  const report = useLoad(
    () =>
      ready ? api<Report>(`/v1/crm/reports/win-rate?from=${from}&to=${to}`) : Promise.resolve(null),
    `${from}|${to}`,
  );
  const r = report.data;

  const table = (title: string, rows: (Group & { key: string; name: string })[]) => (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2>{title}</h2>
      </div>
      <div className="t-tablewrap">
        <table className="t-table">
          <thead>
            <tr>
              <th />
              <th className="n">{tr('رابحة')}</th>
              <th className="n">{tr('خاسرة')}</th>
              <th className="n">{tr('نسبة الفوز')}</th>
              <th className="n">{tr('قيمة الرابحة')}</th>
              <th className="n">{tr('قيمة الخاسرة')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.key}>
                <td>{g.name}</td>
                <td className="n t-num">{g.won}</td>
                <td className="n t-num">{g.lost}</td>
                <td className="n t-num">{g.rate === null ? '—' : `${g.rate}%`}</td>
                <td className="n t-num">{money(g.wonValue, currency)}</td>
                <td className="n t-num">{money(g.lostValue, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('نسبة الفوز بالفرص')}</h1>
          <p className="t-muted">{tr('الفرص التي أُغلقت في الفترة')}</p>
        </div>
        <div className="t-row t-push">
          <Field
            label={tr('من')}
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <Field label={tr('إلى')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>
      {!r ? (
        <Pending error={report.error} retry={report.reload} />
      ) : (
        <>
          {table(tr('الإجمالي'), [{ ...r.total, key: 'total', name: tr('كل الفرص') }])}
          {table(
            tr('حسب المسؤول'),
            r.owners.map((o) => ({
              ...o,
              key: o.ownerId ?? 'none',
              name: o.email ?? tr('بدون مسؤول'),
            })),
          )}
          {table(
            tr('حسب المصدر'),
            r.sources.map((s) => ({
              ...s,
              key: s.source ?? 'none',
              name: s.source ? tr(SOURCE[s.source]!) : tr('غير محدد'),
            })),
          )}
        </>
      )}
    </>
  );
}
