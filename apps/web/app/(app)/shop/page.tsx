'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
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

const TABS: ('' | OrderStatus)[] = ['', 'new', 'accepted', 'shipped', 'delivered', 'cancelled'];

export default function ShopOrdersPage() {
  const { money, currency } = useMoney();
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
          <h1>طلبات المتجر</h1>
          <p>تتحدّث القائمة تلقائيًا.</p>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {loadMore.error ? <Alert tone="bad" title={loadMore.error} /> : null}
      <div className="t-row">
        <div style={{ maxWidth: '100%', overflowX: 'auto' }}>
          <Segments<'' | OrderStatus>
            label="الحالة"
            value={status}
            onChange={setStatus}
            options={TABS.map((s) => [
              s,
              `${s ? ORDER_STATUS[s].text : 'الكل'}${data ? ` (${count(s)})` : ''}`,
            ])}
          />
        </div>
        <input
          className="t-input"
          style={{ maxWidth: 260 }}
          type="search"
          aria-label="بحث برقم الطلب أو الاسم أو الجوال"
          placeholder="رقم الطلب أو الاسم أو الجوال"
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
          {rows.length ? (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>الطلب</th>
                    <th>العميل</th>
                    <th>التوصيل</th>
                    <th>الدفع</th>
                    <th className="n">الأصناف</th>
                    <th className="n">الإجمالي ({currency})</th>
                    <th>الحالة</th>
                    <th>التاريخ</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o) => (
                    <tr key={o.id}>
                      <td>
                        <Link href={`/shop/orders/${o.id}`}>طلب {o.number}</Link>
                      </td>
                      <td>
                        {o.customerName}
                        <br />
                        <span className="t-muted web-url">{o.phone}</span>
                      </td>
                      <td>{[o.deliveryName, o.city].filter(Boolean).join('، ')}</td>
                      <td>{PAYMENT[o.paymentMethod]}</td>
                      <td className="n t-num">{o.itemsCount}</td>
                      <td className="n t-num">{money(o.total)}</td>
                      <td>
                        <span className={`t-badge ${ORDER_STATUS[o.status].tone}`}>
                          {ORDER_STATUS[o.status].text}
                        </span>
                      </td>
                      <td className="t-num">{formatDateTime(o.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="لا توجد طلبات" icon="info">
              تظهر هنا طلبات الزوار من متجرك.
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
                طلبات أقدم
              </button>
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}
