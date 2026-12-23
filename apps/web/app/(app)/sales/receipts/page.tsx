'use client';

import Link from 'next/link';
import { useState } from 'react';
import { money as foreignMoney } from '../../../../components/purchases/common';
import { Messages, useLoad, useMoney } from '../../../../components/sales/common';
import {
  CUSTOMERS,
  customerLabel,
  useSearchList,
  type Customer,
  type ReceiptRow,
} from '../../../../components/sales/data';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';
import { tr } from '../../../../lib/i18n';

export default function ReceiptsPage() {
  const { access } = useSession();
  const { money } = useMoney();
  const [customerId, setCustomerId] = useState('');
  const customers = useSearchList<Customer>(CUSTOMERS);
  const search = useDocSearch();
  const fetchRows = (offset = 0) => {
    const p = new URLSearchParams({ limit: '200' });
    if (customerId) p.set('customerId', customerId);
    if (offset) p.set('offset', String(offset));
    return api<ReceiptRow[]>(search.url(`/v1/sales/receipts?${p}`));
  };
  const list = useLoad(() => fetchRows(), `${customerId}|${search.key}`);
  const older = useMore(list.data, fetchRows);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('سندات القبض')}</h1>
        {can(access, 'sales.receipts.create') ? (
          <div className="t-row t-push">
            <Link href="/sales/receipts/new" className="t-btn t-btn-primary">
              {tr('سند قبض جديد')}
            </Link>
          </div>
        ) : null}
      </div>
      <Messages error={list.error} />
      <section className="t-panel">
        <div className="t-panel-h">
          <select
            className="t-select"
            aria-label={tr('تصفية بالعميل')}
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            <option value="">{tr('كل العملاء')}</option>
            {customers.rows.map((c) => (
              <option key={c.id} value={c.id}>
                {customerLabel(c)}
              </option>
            ))}
          </select>
        </div>
        <DocSearch search={search} />
        {!older.rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : older.rows.length === 0 ? (
          <Empty title={tr('لا توجد سندات قبض')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('العميل')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th className="n">{tr('المبلغ')}</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={`/sales/receipts/${r.id}`}>{r.number}</Link>
                    </td>
                    <td>{customerLabel(customers.byId.get(r.customerId))}</td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td className="n t-num">
                      {money(r.amount)}
                      {r.currency ? (
                        <span className="t-sub">
                          {foreignMoney(r.fxAmount!, r.currency)} {r.currency}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
    </>
  );
}
