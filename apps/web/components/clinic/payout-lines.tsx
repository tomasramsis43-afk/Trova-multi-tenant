'use client';

import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { KIND, money, ROLE, ruleText, type ShareLine } from './payout-data';

/** The services behind an amount, line by line; names only where the server sent them. */
export function ShareLines({ lines }: { lines: ShareLine[] }) {
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('التاريخ')}</th>
            <th>{tr('الملف والفاتورة')}</th>
            <th>{tr('الخدمة')}</th>
            <th>{tr('الوعاء قبل الضريبة')}</th>
            <th>{tr('القاعدة')}</th>
            <th>{tr('المستحق')}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td data-label={tr('التاريخ')}>
                <bdi>{formatDate(l.date)}</bdi>
              </td>
              <td data-label={tr('الملف والفاتورة')}>
                <bdi>{l.fileNo}</bdi> · <bdi>{l.invoice}</bdi>
                {l.patient ? <span style={{ display: 'block' }}>{l.patient}</span> : null}
              </td>
              <td data-label={tr('الخدمة')} className="c-title">
                {tr(KIND[l.kind] ?? l.kind)}
                {l.service ? `: ${l.service}` : ''}
                {ROLE[l.role] ? <span className="t-muted"> ({tr(ROLE[l.role]!)})</span> : null}
              </td>
              <td data-label={tr('الوعاء قبل الضريبة')}>
                <bdi dir="ltr">{money(l.base)}</bdi>
              </td>
              <td data-label={tr('القاعدة')}>
                <bdi>{ruleText(l)}</bdi>
              </td>
              <td data-label={tr('المستحق')}>
                <bdi dir="ltr">{money(l.amount)}</bdi>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
