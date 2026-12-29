'use client';

import Link from 'next/link';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { suits } from '../../lib/sector-screens';
import { Messages, StatusBadge, useLoad, useMoney } from '../sales/common';
import { DOC_KIND } from '../sales/doc-editor';
import { Empty, Loading } from '../ui';
import { PROJECTS } from './data';
import { tr } from '../../lib/i18n';

interface Doc {
  id: string;
  number: string | null;
  status: string;
  date: string;
  /** A stock adjustment that was undone. */
  reversed?: boolean;
}
interface Documents {
  sales: (Doc & { kind: 'quote' | 'order' | 'invoice' | 'credit_note'; total: string })[] | null;
  purchases: (Doc & { kind: 'order' | 'invoice' | 'return'; total: string })[] | null;
  stock: Doc[] | null;
}

const SALES = {
  quote: { name: 'عرض سعر', page: DOC_KIND.quote.page },
  order: { name: 'أمر بيع', page: DOC_KIND.order.page },
  invoice: { name: 'فاتورة مبيعات', page: DOC_KIND.invoice.page },
  credit_note: { name: 'إشعار دائن', page: (id: string) => `/sales/credit-notes/${id}` },
};
const PURCHASES = {
  order: { name: 'أمر شراء', page: (id: string) => `/purchases/orders?id=${id}` },
  invoice: { name: 'فاتورة شراء', page: (id: string) => `/purchases/invoices?id=${id}` },
  return: { name: 'مرتجع شراء', page: (id: string) => `/purchases/returns?id=${id}` },
};

export function ProjectDocuments({ projectId, closed }: { projectId: string; closed: boolean }) {
  const { access } = useSession();
  const { money } = useMoney();
  const docs = useLoad(() => api<Documents>(`${PROJECTS}/${projectId}/documents`), projectId);
  const may = (module: string, permission: string) =>
    !closed && access.modules.includes(module) && can(access, permission);
  const sells = may('sales', 'sales.invoices.create');

  const section = (
    title: string,
    rows: (Doc & { total?: string; name: string; href: string })[],
  ) => (
    <section className="t-panel" aria-label={title}>
      <div className="t-panel-h">
        <h2>{title}</h2>
      </div>
      {rows.length === 0 ? (
        <Empty title={tr('لا توجد مستندات')} icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('المستند')}</th>
                <th>{tr('الرقم')}</th>
                <th>{tr('التاريخ')}</th>
                <th>{tr('الحالة')}</th>
                {rows.some((r) => r.total !== undefined) ? (
                  <th className="n">{tr('الإجمالي')}</th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td>
                    <Link className="t-num" href={r.href}>
                      {r.number ?? tr('مسودة')}
                    </Link>
                  </td>
                  <td className="t-num">{formatDate(r.date)}</td>
                  <td>
                    {r.reversed ? (
                      <span className="t-badge is-bad">{tr('معكوسة')}</span>
                    ) : (
                      <StatusBadge status={r.status} />
                    )}
                  </td>
                  {r.total !== undefined ? <td className="n t-num">{money(r.total)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );

  const d = docs.data;
  return (
    <>
      <div className="t-row">
        {sells ? (
          <>
            <Link
              className="t-btn t-btn-secondary"
              href={`/sales/invoices/new?project=${projectId}`}
            >
              {tr('فاتورة مبيعات جديدة')}
            </Link>
            {suits('sales-orders', access) ? (
              <Link
                className="t-btn t-btn-secondary"
                href={`/sales/orders/new?kind=quote&project=${projectId}`}
              >
                {tr('عرض سعر جديد')}
              </Link>
            ) : null}
          </>
        ) : null}
        {may('purchases', 'purchases.invoices.create') ? (
          <Link className="t-btn t-btn-secondary" href={`/purchases/invoices?project=${projectId}`}>
            {tr('فاتورة شراء جديدة')}
          </Link>
        ) : null}
        {may('inventory', 'inventory.adjustments.create') && suits('adjustments', access) ? (
          <Link
            className="t-btn t-btn-secondary"
            href={`/inventory/adjustments/new?project=${projectId}`}
          >
            {tr('صرف مواد')}
          </Link>
        ) : null}
      </div>
      <Messages error={docs.error} />
      {!d ? (
        docs.error ? null : (
          <Loading />
        )
      ) : (
        <>
          {d.sales
            ? section(
                tr('المبيعات'),
                d.sales.map((r) => ({
                  ...r,
                  name: tr(SALES[r.kind].name),
                  href: SALES[r.kind].page(r.id),
                })),
              )
            : null}
          {d.purchases
            ? section(
                tr('المشتريات'),
                d.purchases.map((r) => ({
                  ...r,
                  name: tr(PURCHASES[r.kind].name),
                  href: PURCHASES[r.kind].page(r.id),
                })),
              )
            : null}
          {d.stock
            ? section(
                tr('المواد المصروفة'),
                d.stock.map((r) => ({
                  ...r,
                  name: tr('صرف مواد'),
                  href: `/inventory/adjustments/${r.id}`,
                })),
              )
            : null}
          {!d.sales && !d.purchases && !d.stock ? (
            <section className="t-panel">
              <Empty title={tr('لا توجد مستندات يمكنك رؤيتها')} icon="info" />
            </section>
          ) : null}
        </>
      )}
    </>
  );
}
