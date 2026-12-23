'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import {
  Messages,
  Segments,
  StatusBadge,
  useLoad,
  useMoney,
} from '../../../../components/sales/common';
import {
  CUSTOMERS,
  customerLabel,
  useSearchList,
  type Customer,
  type ListRow,
} from '../../../../components/sales/data';
import { DOC_KIND } from '../../../../components/sales/doc-editor';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';

type Kind = 'quote' | 'order';

function Orders() {
  const { access } = useSession();
  const { money } = useMoney();
  const initial = useSearchParams().get('kind') === 'order' ? 'order' : 'quote';
  const [kind, setKind] = useState<Kind>(initial);
  const [status, setStatus] = useState('');
  const customers = useSearchList<Customer>(CUSTOMERS);
  const search = useDocSearch();
  const fetchRows = (offset = 0) => {
    const p = new URLSearchParams({ limit: '200' });
    if (status) p.set('status', status);
    if (offset) p.set('offset', String(offset));
    return api<ListRow[]>(search.url(`${DOC_KIND[kind].api}?${p}`));
  };
  const list = useLoad(
    async () => ({ kind, rows: await fetchRows() }),
    `${kind}|${status}|${search.key}`,
  );
  const older = useMore(list.data?.kind === kind ? list.data.rows : null, fetchRows);
  const rows = older.rows;

  return (
    <>
      <div className="t-ph">
        <h1>عروض الأسعار وأوامر البيع</h1>
        {can(access, 'sales.invoices.create') ? (
          <div className="t-row t-push">
            <Link href={`/sales/orders/new?kind=${kind}`} className="t-btn t-btn-primary">
              {kind === 'quote' ? 'عرض سعر جديد' : 'أمر بيع جديد'}
            </Link>
          </div>
        ) : null}
      </div>
      <Messages error={list.error} />
      <section className="t-panel">
        <div className="t-panel-h t-row">
          <Segments<Kind>
            label="النوع"
            value={kind}
            onChange={setKind}
            options={[
              ['quote', 'عروض الأسعار'],
              ['order', 'أوامر البيع'],
            ]}
          />
          <select
            className="t-select t-push"
            aria-label="الحالة"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">كل الحالات</option>
            <option value="draft">مسودة</option>
            <option value="pending_approval">بانتظار الموافقة</option>
            <option value="confirmed">مؤكد</option>
            <option value="converted">محوّل</option>
            <option value="rejected">مرفوض</option>
            <option value="cancelled">ملغي</option>
          </select>
        </div>
        <DocSearch search={search} />
        {!rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title="لا توجد مستندات" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرقم</th>
                  <th>العميل</th>
                  <th>التاريخ</th>
                  <th className="n">الإجمالي</th>
                  <th>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={DOC_KIND[kind].page(r.id)}>{r.number ?? 'مسودة'}</Link>
                    </td>
                    <td>{customerLabel(customers.byId.get(r.customerId))}</td>
                    <td className="t-num">{formatDate(r.date)}</td>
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

export default function OrdersPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Orders />
    </Suspense>
  );
}
