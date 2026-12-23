'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Messages, Segments, StatusBadge, useLoad, useMoney } from './common';
import { CUSTOMERS, customerLabel, useSearchList, type Customer, type ListRow } from './data';
import { Empty, Loading } from '../ui';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { MoreRows, useMore } from '../paged';
import { DocSearch, useDocSearch } from '../doc-search';
import { tr } from '../../lib/i18n';

type Filter = '' | 'draft' | 'pending_approval' | 'posted' | 'rejected';

/** The list as it was, for a server that has no summary or open amounts yet. */
export function PlainInvoiceList() {
  const { access } = useSession();
  const { money } = useMoney();
  const [status, setStatus] = useState<Filter>('');
  const [customerId, setCustomerId] = useState('');
  const customers = useSearchList<Customer>(CUSTOMERS);
  const search = useDocSearch();
  const fetchRows = (offset = 0) => {
    const p = new URLSearchParams({ limit: '200' });
    if (status) p.set('status', status);
    if (customerId) p.set('customerId', customerId);
    if (offset) p.set('offset', String(offset));
    return api<ListRow[]>(search.url(`/v1/sales/invoices?${p}`));
  };
  const list = useLoad(() => fetchRows(), `${status}|${customerId}|${search.key}`);
  const older = useMore(list.data, fetchRows);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('فواتير المبيعات')}</h1>
        {can(access, 'sales.invoices.create') ? (
          <div className="t-row t-push">
            <Link href="/sales/invoices/new" className="t-btn t-btn-primary">
              {tr('فاتورة جديدة')}
            </Link>
          </div>
        ) : null}
      </div>
      <Messages error={list.error} />
      <section className="t-panel">
        <div className="t-panel-h t-row">
          <Segments<Filter>
            label={tr('الحالة')}
            value={status}
            onChange={setStatus}
            options={[
              ['', tr('الكل')],
              ['draft', tr('مسودات')],
              ['pending_approval', tr('بانتظار الموافقة')],
              ['posted', tr('مرحّلة')],
              ['rejected', tr('مرفوضة')],
            ]}
          />
          <select
            className="t-select t-push"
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
          <Empty title={tr('لا توجد فواتير')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('العميل')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('الاستحقاق')}</th>
                  <th className="n">{tr('الإجمالي')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={`/sales/invoices/${r.id}`}>{r.number ?? tr('مسودة')}</Link>
                    </td>
                    <td>{customerLabel(customers.byId.get(r.customerId))}</td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td className="t-num">{formatDate(r.dueDate)}</td>
                    <td className="n t-num">{money(r.total)}</td>
                    <td>
                      <StatusBadge status={r.status} />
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
