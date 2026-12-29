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
import { foreignMoney } from '../../../../components/sales/fx';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';
import { tr } from '../../../../lib/i18n';

export default function CreditNotesPage() {
  const { access } = useSession();
  const { money } = useMoney();
  const customers = useSearchList<Customer>(CUSTOMERS);
  const search = useDocSearch();
  const fetchRows = (offset = 0) =>
    api<ListRow[]>(
      search.url(`/v1/sales/credit-notes?limit=200${offset ? `&offset=${offset}` : ''}`),
    );
  const list = useLoad(() => fetchRows(), search.key);
  const older = useMore(list.data, fetchRows);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الإشعارات الدائنة')}</h1>
        {can(access, 'sales.invoices.create') ? (
          <div className="t-row t-push">
            <Link href="/sales/credit-notes/new" className="t-btn t-btn-primary">
              {tr('إشعار جديد')}
            </Link>
          </div>
        ) : null}
      </div>
      <Messages error={list.error} />
      <section className="t-panel">
        <DocSearch search={search} />
        {!older.rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : older.rows.length === 0 ? (
          <Empty title={tr('لا توجد إشعارات دائنة')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('العميل')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('الفاتورة')}</th>
                  <th className="n">{tr('الإجمالي')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={`/sales/credit-notes/${r.id}`}>{r.number ?? tr('مسودة')}</Link>
                      {r.priceOnly ? <span className="t-sub">{tr('تخفيض سعر')}</span> : null}
                    </td>
                    <td>{customerLabel(customers.byId.get(r.customerId))}</td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>
                      <Link href={`/sales/invoices/${r.invoiceId}`}>{tr('عرض الفاتورة')}</Link>
                    </td>
                    <td className="n t-num">
                      {money(r.total)}
                      {r.currency ? (
                        <small className="t-muted">
                          {' '}
                          {foreignMoney(r.fxTotal!, r.currency)} {r.currency}
                        </small>
                      ) : null}
                    </td>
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
