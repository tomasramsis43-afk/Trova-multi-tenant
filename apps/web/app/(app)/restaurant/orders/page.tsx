'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BranchPicker } from '../../../../components/restaurant/branch-picker';
import {
  ORDER_STATUS,
  R,
  useBranch,
  useLive,
  type OrderRow,
  type OrderStatus,
} from '../../../../components/restaurant/data';
import { Segments, useMoney } from '../../../../components/sales/common';
import { Alert, Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDateTime } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { orderPlace } from '../../../../lib/pos/orders';

export default function OrderHistoryPage() {
  const { money } = useMoney();
  const { branches, branchId, choose, error: branchError } = useBranch();
  const [status, setStatus] = useState<'' | OrderStatus>('');
  const [day, setDay] = useState(() => today());
  const query = new URLSearchParams({
    branchId: branchId ?? '',
    ...(status ? { status } : {}),
    ...(day ? { day } : {}),
    limit: '200',
  }).toString();
  const { data, error } = useLive(
    () => api<OrderRow[]>(`${R}/orders?${query}`),
    branchId ? query : null,
  );

  return (
    <>
      <div className="t-ph">
        <h1>سجل الطلبات</h1>
        <div className="t-row t-push">
          <BranchPicker branches={branches} value={branchId} onChange={choose} />
        </div>
      </div>
      {(branchError ?? error) ? <Alert tone="bad" title={(branchError ?? error)!} /> : null}
      <div className="t-row">
        <Segments<'' | OrderStatus>
          label="الحالة"
          value={status}
          onChange={setStatus}
          options={[
            ['', 'الكل'],
            ['open', 'مفتوحة'],
            ['paid', 'مدفوعة'],
            ['cancelled', 'ملغاة'],
          ]}
        />
        <input
          className="t-input rs-day"
          type="date"
          aria-label="اليوم"
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
      </div>
      {!data ? (
        error || branchError ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          {data.length ? (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>الطلب</th>
                    <th>المكان</th>
                    <th>العميل</th>
                    <th>الحالة</th>
                    <th className="n">الإجمالي</th>
                    <th>فُتح</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((o) => (
                    <tr key={o.id}>
                      <td>
                        <Link href={`/restaurant/orders/${o.id}`}>طلب {o.number}</Link>
                      </td>
                      <td>{orderPlace(o)}</td>
                      <td>{o.customerName ?? ''}</td>
                      <td>
                        <span className={`t-badge ${ORDER_STATUS[o.status].tone}`}>
                          {ORDER_STATUS[o.status].text}
                        </span>
                      </td>
                      <td className="n t-num">{o.total === null ? '' : money(o.total)}</td>
                      <td className="t-num">{formatDateTime(o.openedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="لا توجد طلبات مطابقة" icon="info" />
          )}
        </section>
      )}
    </>
  );
}
