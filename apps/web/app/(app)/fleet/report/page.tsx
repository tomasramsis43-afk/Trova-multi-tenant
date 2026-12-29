'use client';

import Link from 'next/link';
import { useState } from 'react';
import { FLEET, type Options, type ReportRow } from '../../../../components/fleet/data';
import { money, Pending, useLoad } from '../../../../components/purchases/common';
import { Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { FLEET_ERRORS } from '../../../../lib/messages/fleet';

export default function FleetReportPage() {
  const [from, setFrom] = useState(`${today().slice(0, 8)}01`);
  const [to, setTo] = useState(today());
  const data = useLoad(
    async () => {
      const [report, options] = await Promise.all([
        api<{ rows: ReportRow[] }>(`${FLEET}/report?from=${from}&to=${to}`),
        api<Options>(`${FLEET}/options`),
      ]);
      return { rows: report.rows, currency: options.currency };
    },
    `${from}_${to}`,
    FLEET_ERRORS,
  );

  return (
    <>
      <div className="t-ph">
        <h1>{tr('ربحية السيارات')}</h1>
        <div className="t-row t-push">
          <Link href="/fleet/vehicles" className="t-btn t-btn-ghost">
            {tr('السيارات')}
          </Link>
        </div>
      </div>
      <div className="t-row">
        <Field
          label={tr('من تاريخ')}
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <Field
          label={tr('إلى تاريخ')}
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
      </div>
      <p className="t-muted">
        {tr('الإيراد من الرحلات المفوترة قبل الضريبة، والمصروفات المرحلة قبل الضريبة.')}
      </p>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : data.data.rows.length === 0 ? (
        <Empty title={tr('ابدأ بإضافة سياراتك')} icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('السيارة')}</th>
                <th>{tr('الرحلات')}</th>
                <th>{tr('الإيراد')}</th>
                <th>{tr('المصروفات')}</th>
                <th>{tr('الصافي')}</th>
              </tr>
            </thead>
            <tbody>
              {data.data.rows.map((r) => (
                <tr key={r.vehicleId}>
                  <td data-label={tr('السيارة')} className="c-title">
                    <Link href={`/fleet/vehicles/${r.vehicleId}`}>
                      {r.plate} {r.name}
                    </Link>
                  </td>
                  <td data-label={tr('الرحلات')}>
                    {r.trips}
                    {r.unbilled ? (
                      <span className="t-badge is-warn">
                        {tr('{n} لسه ما اتفوترتش', { n: r.unbilled })}
                      </span>
                    ) : null}
                  </td>
                  <td data-label={tr('الإيراد')}>{money(r.revenue, data.data!.currency)}</td>
                  <td data-label={tr('المصروفات')}>{money(r.cost, data.data!.currency)}</td>
                  <td data-label={tr('الصافي')}>{money(r.profit, data.data!.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
