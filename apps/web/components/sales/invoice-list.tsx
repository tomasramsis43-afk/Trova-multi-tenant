'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { urlId } from '../../lib/commands';
import { listHeadline, type InvoiceSummary } from '../../lib/invoices';
import { today as localToday } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { DocSearch, useDocSearch } from '../doc-search';
import { MoreRows, useMore } from '../paged';
import { Empty, Loading } from '../ui';
import { Messages, useLoad, useMoney } from './common';
import { CUSTOMERS, customerLabel, findCustomer, useSearchList, type Customer } from './data';
import { InvoiceTable, type InvoiceRow, type View } from './invoice-table';
import { PlainInvoiceList } from './plain-list';
import { ReminderDialog, type Reminder } from './reminder-dialog';
import { tr } from '../../lib/i18n';

const VIEWS: [View, string][] = [
  ['unpaid', 'غير مسددة'],
  ['overdue', 'متأخرة'],
  ['paid', 'مسددة'],
  ['draft', 'مسودات'],
  ['pending_approval', 'بانتظار الموافقة'],
  ['rejected', 'مرفوضة'],
  ['all', 'الكل'],
];

const EMPTY: Record<View, string> = {
  unpaid: 'لا توجد فواتير غير مسددة',
  overdue: 'لا توجد فواتير متأخرة',
  paid: 'لا توجد فواتير مسددة بعد',
  draft: 'لا توجد مسودات',
  pending_approval: 'لا شيء بانتظار الموافقة',
  rejected: 'لا توجد فواتير مرفوضة',
  all: 'لا توجد فواتير',
};

/** An older server takes `summary` for an invoice id: 400 or 404. */
const olderServer = (err: unknown) =>
  err instanceof ApiError && (err.status === 400 || err.status === 404);

export function InvoiceList() {
  const { access } = useSession();
  const { currency } = useMoney();
  const params = useSearchParams();
  const asked = params.get('view');
  const view = VIEWS.find(([v]) => v === asked)?.[0] ?? 'unpaid';
  const today = localToday();
  const askedCustomer = urlId(params.get('customer'));
  const [customerId, setCustomerId] = useState(askedCustomer);
  const [reminder, setReminder] = useState<Reminder | null>(null);
  const customers = useSearchList<Customer>(CUSTOMERS);
  const search = useDocSearch();

  // ?customer= filters the list; its name is fetched, and a nobody's id is dropped.
  const searchCustomers = customers.search;
  useEffect(() => {
    setCustomerId(askedCustomer);
    if (!askedCustomer) return;
    let stop = false;
    findCustomer(askedCustomer)
      .then(async (c) => {
        if (stop) return;
        if (c) await searchCustomers(c.code);
        else pickCustomer('');
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [askedCustomer, searchCustomers]);

  /** The address follows the filter, so it does not come back once removed. */
  function pickCustomer(id: string) {
    setCustomerId(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('customer', id);
    else url.searchParams.delete('customer');
    window.history.replaceState(null, '', url);
  }

  const summary = useLoad(
    () =>
      api<InvoiceSummary>(`/v1/sales/invoices/summary?date=${today}`).catch((err) => {
        if (olderServer(err)) return 'old' as const;
        throw err;
      }),
    `${view}|${today}`,
  );
  const fetchRows = (offset = 0) => {
    const p = new URLSearchParams({ limit: '200' });
    if (view === 'unpaid' || view === 'overdue' || view === 'paid') {
      p.set('view', view);
      p.set('date', today);
    } else if (view !== 'all') p.set('status', view);
    if (customerId) p.set('customerId', customerId);
    if (offset) p.set('offset', String(offset));
    return api<InvoiceRow[]>(search.url(`/v1/sales/invoices?${p}`));
  };
  const key = `${view}|${today}|${customerId}|${search.key}`;
  // The rows remember their view, so another view's rows are never shown under its columns.
  const list = useLoad(async () => ({ view, rows: await fetchRows() }), key);
  const older = useMore(list.data?.rows, fetchRows);

  const rows = list.data?.view === view ? older.rows : null;
  const oldRows = rows?.some((r) => r.open === undefined) ?? false;
  if (summary.data === 'old' || oldRows) return <PlainInvoiceList />;
  if (!summary.data && !summary.error) return <Loading />;
  const sums = summary.data;
  const owing = view === 'unpaid' || view === 'overdue';

  const pills = VIEWS.filter(([v]) => {
    if (v !== 'pending_approval' && v !== 'rejected') return true;
    return v === view || (sums?.counts[v] ?? 0) > 0;
  });
  const filtered = Boolean(customerId || search.key);

  return (
    <>
      <div className="t-ph t-invhead">
        <div>
          <h1>{sums ? listHeadline(sums, currency) : tr('فواتير المبيعات')}</h1>
          {owing ? (
            <p>{tr('العلامة في المنتصف هي موعد السداد. البرتقالي بعده، والأزرق ما زال قبله.')}</p>
          ) : null}
        </div>
        {can(access, 'sales.invoices.create') ? (
          <Link href="/sales/invoices/new" className="t-btn t-btn-primary t-push">
            {tr('فاتورة جديدة')}
          </Link>
        ) : null}
      </div>
      <nav className="t-pills" aria-label={tr('عرض الفواتير')}>
        {pills.map(([v, text]) => (
          <Link
            key={v}
            href={[
              '/sales/invoices',
              [
                v === 'unpaid' ? '' : `view=${v}`,
                customerId ? `customer=${encodeURIComponent(customerId)}` : '',
              ]
                .filter(Boolean)
                .join('&'),
            ]
              .filter(Boolean)
              .join('?')}
            aria-current={v === view ? 'page' : undefined}
            scroll={false}
          >
            {tr(text)}
            {sums && (v === 'unpaid' || v === 'overdue') ? ` ${sums.counts[v]}` : ''}
          </Link>
        ))}
      </nav>
      {customerId ? (
        <p className="t-row">
          <span>
            {tr('العميل:')} {customers.byId.get(customerId)?.nameAr ?? tr('العميل المحدد')}
          </span>
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            onClick={() => pickCustomer('')}
          >
            {tr('إلغاء تصفية العميل')}
          </button>
        </p>
      ) : null}
      <details className="t-filters">
        <summary>{filtered ? tr('تصفية وبحث (مفعّلة)') : tr('تصفية وبحث')}</summary>
        <div className="t-panel">
          <div className="t-panel-h t-row">
            <select
              className="t-select"
              aria-label={tr('تصفية بالعميل')}
              value={customerId}
              onChange={(e) => pickCustomer(e.target.value)}
            >
              <option value="">{tr('كل العملاء')}</option>
              {customerId && !customers.byId.has(customerId) ? (
                <option value={customerId}>{tr('العميل المحدد')}</option>
              ) : null}
              {customers.rows.map((c) => (
                <option key={c.id} value={c.id}>
                  {customerLabel(c)}
                </option>
              ))}
            </select>
          </div>
          <DocSearch search={search} />
        </div>
      </details>
      <Messages error={list.error ?? summary.error} />
      <section className="t-panel t-invpanel" aria-label={tr('الفواتير')}>
        {!rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title={filtered ? tr('لا توجد فواتير مطابقة') : tr(EMPTY[view])} icon="info" />
        ) : (
          <InvoiceTable rows={rows} view={view} today={today} onRemind={setReminder} />
        )}
        {rows ? <MoreRows list={older} /> : null}
      </section>
      {reminder ? <ReminderDialog reminder={reminder} onClose={() => setReminder(null)} /> : null}
    </>
  );
}
