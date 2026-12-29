'use client';

import Link from 'next/link';
import { RE, type Sale } from '../../../../components/real-estate/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../../lib/messages/real-estate';

export default function SalesPage() {
  const list = useLoad(() => api<Sale[]>(`${RE}/sales`), '', REAL_ESTATE_ERRORS);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('بيع الوحدات')}</h1>
        <div className="t-row t-push">
          <Link href="/realestate" className="t-btn t-btn-ghost">
            {tr('العقارات')}
          </Link>
        </div>
      </div>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : list.data.length === 0 ? (
        <Empty title={tr('لا توجد وحدات مباعة. يتم البيع من زر «بيع» على الوحدة الشاغرة.')} />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('رقم العقد')}</th>
                <th>{tr('المشتري')}</th>
                <th>{tr('الوحدة')}</th>
                <th>{tr('تاريخ البيع')}</th>
                <th>{tr('السعر')}</th>
                <th>{tr('المحصل')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((s) => (
                <tr key={s.id}>
                  <td data-label={tr('رقم العقد')} className="c-title">
                    <Link href={`/realestate/sales/${s.id}`}>{s.number}</Link>{' '}
                    {s.cancelled ? <span className="t-badge is-bad">{tr('ملغي')}</span> : null}
                  </td>
                  <td data-label={tr('المشتري')}>{s.buyer}</td>
                  <td data-label={tr('الوحدة')}>
                    {s.property} - {s.unit}
                  </td>
                  <td data-label={tr('تاريخ البيع')} className="t-num">
                    {formatDate(s.date)}
                  </td>
                  <td data-label={tr('السعر')} className="t-num">
                    {formatAmount(s.price)}
                  </td>
                  <td data-label={tr('المحصل')} className="t-num">
                    {formatAmount(s.paid)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
