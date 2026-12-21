'use client';

import Link from 'next/link';
import { Messages, StatusBadge, useLoad, useMoney } from '../../../../components/sales/common';
import {
  CUSTOMERS,
  customerLabel,
  useSearchList,
  type Customer,
  type ListRow,
} from '../../../../components/sales/data';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function CreditNotesPage() {
  const { access } = useSession();
  const { money } = useMoney();
  const customers = useSearchList<Customer>(CUSTOMERS);
  const list = useLoad(() => api<ListRow[]>('/v1/sales/credit-notes?limit=200'), 'all');

  return (
    <>
      <div className="t-ph">
        <h1>الإشعارات الدائنة</h1>
        {can(access, 'sales.invoices.create') ? (
          <div className="t-row t-push">
            <Link href="/sales/credit-notes/new" className="t-btn t-btn-primary">
              إشعار جديد
            </Link>
          </div>
        ) : null}
      </div>
      <Messages error={list.error} />
      <section className="t-panel">
        {!list.data ? (
          list.error ? null : (
            <Loading />
          )
        ) : list.data.length === 0 ? (
          <Empty title="لا توجد إشعارات دائنة" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرقم</th>
                  <th>العميل</th>
                  <th>التاريخ</th>
                  <th>الفاتورة</th>
                  <th className="n">الإجمالي</th>
                  <th>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={`/sales/credit-notes/${r.id}`}>{r.number ?? 'مسودة'}</Link>
                    </td>
                    <td>{customerLabel(customers.byId.get(r.customerId))}</td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>
                      <Link href={`/sales/invoices/${r.invoiceId}`}>عرض الفاتورة</Link>
                    </td>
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
      </section>
    </>
  );
}
