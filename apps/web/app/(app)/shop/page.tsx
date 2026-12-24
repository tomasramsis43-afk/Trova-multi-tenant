'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PHONE, useMedia } from '../../../components/home/use-media';
import { useLive } from '../../../components/restaurant/data';
import { Segments, useAction, useMoney } from '../../../components/sales/common';
import {
  ORDER_STATUS,
  PAYMENT,
  SHOP,
  type OrderList,
  type OrderRow,
  type OrderStatus,
} from '../../../components/shop-admin/data';
import { Alert, Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDateTime } from '../../../lib/format';
import { tr } from '../../../lib/i18n';

const TABS: ('' | OrderStatus)[] = ['', 'new', 'accepted', 'shipped', 'delivered', 'cancelled'];

export default function ShopOrdersPage() {
  const { money, currency } = useMoney();
  const phone = useMedia(PHONE);
  const [status, setStatus] = useState<'' | OrderStatus>('');
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setQ(input.trim()), 300);
    return () => window.clearTimeout(t);
  }, [input]);
  const query = new URLSearchParams({
    ...(status ? { status } : {}),
    ...(q ? { q } : {}),
    limit: '50',
  }).toString();
  const { data, error } = useLive(() => api<OrderList>(`${SHOP}/orders?${query}`), query, 15_000);

  // Older pages are read on demand; only the first one is refreshed.
  const [older, setOlder] = useState<{ query: string; rows: OrderRow[]; next: string | null }>({
    query: '',
    rows: [],
    next: null,
  });
  const more = older.query === query ? older : null;
  const next = more ? more.next : (data?.next ?? null);
  const loadMore = useAction();
  const rows = data
    ? [...data.rows, ...(more?.rows ?? []).filter((r) => !data.rows.some((d) => d.id === r.id))]
    : [];
  const count = (s: '' | OrderStatus) =>
    s
      ? (data?.counts[s] ?? 0)
      : Object.values(data?.counts ?? {}).reduce((a, b) => a + (b ?? 0), 0);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('طلبات المتجر')}</h1>
          <p>{tr('تتحدّث القائمة تلقائيًا.')}</p>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {loadMore.error ? <Alert tone="bad" title={loadMore.error} /> : null}
      <div className="t-row">
        <div style={{ maxWidth: '100%', overflowX: 'auto' }}>
          <Segments<'' | OrderStatus>
            label={tr('الحالة')}
            value={status}
            onChange={setStatus}
            options={TABS.map((s) => [
              s,
              `${s ? tr(ORDER_STATUS[s].text) : tr('الكل')}${data ? ` (${count(s)})` : ''}`,
            ])}
          />
        </div>
        <input
          className="t-input"
          style={{ maxWidth: 260 }}
          type="search"
          aria-label={tr('بحث برقم الطلب أو الاسم أو الجوال')}
          placeholder={tr('رقم الطلب أو الاسم أو الجوال')}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
      </div>
      {!data ? (
        error ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          {rows.length && phone ? (
            // A phone shows each order whole: a table would hide its total and state.
            <ul className="t-cards">
              {rows.map((o) => (
                <li key={o.id}>
                  <span className="t-row">
                    <Link href={`/shop/orders/${o.id}`}>
                      {tr('طلب {number}: {name}', { number: o.number, name: o.customerName })}
                    </Link>
                    <span className={`t-badge ${ORDER_STATUS[o.status].tone}`}>
                      {tr(ORDER_STATUS[o.status].text)}
                    </span>
                  </span>
                  <small className="t-muted">
                    <b className="t-num">{money(o.total)}</b> {currency}
                    {' · '}
                    {[o.deliveryName, o.city].filter(Boolean).join(tr('، '))}
                  </small>
                </li>
              ))}
            </ul>
          ) : rows.length ? (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('الطلب')}</th>
                    <th>{tr('العميل')}</th>
                    <th>{tr('التوصيل')}</th>
                    <th>{tr('الدفع')}</th>
                    <th className="n">{tr('الأصناف')}</th>
                    <th className="n">{tr('الإجمالي ({currency})', { currency })}</th>
                    <th>{tr('الحالة')}</th>
                    <th>{tr('التاريخ')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o) => (
                    <tr key={o.id}>
                      <td>
                        <Link href={`/shop/orders/${o.id}`}>
                          {tr('طلب {number}', { number: o.number })}
                        </Link>
                      </td>
                      <td>
                        {o.customerName}
                        <br />
                        <span className="t-muted web-url">{o.phone}</span>
                      </td>
                      <td>{[o.deliveryName, o.city].filter(Boolean).join(tr('، '))}</td>
                      <td>{tr(PAYMENT[o.paymentMethod])}</td>
                      <td className="n t-num">{o.itemsCount}</td>
                      <td className="n t-num">{money(o.total)}</td>
                      <td>
                        <span className={`t-badge ${ORDER_STATUS[o.status].tone}`}>
                          {tr(ORDER_STATUS[o.status].text)}
                        </span>
                      </td>
                      <td className="t-num">{formatDateTime(o.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد طلبات', undefined, 'shop')} icon="info">
              {tr('تظهر هنا طلبات الزوار من متجرك.')}
            </Empty>
          )}
          {next ? (
            <div className="t-panel-f">
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={loadMore.busy}
                onClick={() =>
                  void loadMore.run(async () => {
                    const page = await api<OrderList>(
                      `${SHOP}/orders?${query}&before=${encodeURIComponent(next)}`,
                    );
                    setOlder({
                      query,
                      rows: [...(more?.rows ?? []), ...page.rows],
                      next: page.next,
                    });
                  })
                }
              >
                {tr('طلبات أقدم')}
              </button>
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}
