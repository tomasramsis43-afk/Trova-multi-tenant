'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BranchPicker } from '../../../../components/restaurant/branch-picker';
import {
  DELIVERY_STATE,
  minutesSince,
  R,
  useBranch,
  useLive,
  useRun,
  type DeliveryState,
  type Driver,
} from '../../../../components/restaurant/data';
import { Alert, Empty, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Row {
  id: string;
  number: number;
  customerName: string | null;
  phone: string | null;
  address: string | null;
  status: 'open' | 'paid';
  state: DeliveryState;
  zoneName: string | null;
  driverId: string | null;
  driverName: string | null;
  unsent: number;
  cooking: number;
  total: string;
  unpaid: string;
  returnReason: string | null;
  openedAt: string;
  dispatchedAt: string | null;
}

export default function DeliveryPage() {
  const { access } = useSession();
  const may = can(access, 'restaurant.orders.manage');
  const { branches, branchId, choose, error: branchError } = useBranch();
  const board = useLive(() => api<Row[]>(`${R}/delivery?branchId=${branchId}`), branchId, 20000);
  const drivers = useLive(
    () => api<Driver[]>(`${R}/drivers?branchId=${branchId}`),
    branchId ? `drivers:${branchId}` : null,
  );
  const { busy, error, run } = useRun();
  const [chosen, setChosen] = useState<Record<string, string>>({});

  const move = (id: string, body: object) =>
    void run(async () => {
      try {
        await api(`${R}/orders/${id}/delivery`, { method: 'POST', body });
      } finally {
        await board.reload();
      }
    });

  const failed = branchError ?? board.error ?? drivers.error;
  const active = drivers.data?.filter((d) => d.isActive) ?? [];
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('متابعة التوصيل')}</h1>
          <p>{tr('طلبات التوصيل من المطبخ حتى باب العميل، ومن يحملها.')}</p>
        </div>
        <div className="t-row t-push">
          <BranchPicker branches={branches} value={branchId} onChange={choose} />
        </div>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      {!board.data ? (
        failed ? null : (
          <Loading />
        )
      ) : board.data.length === 0 ? (
        <Empty title={tr('لا توجد طلبات توصيل الآن')} />
      ) : (
        <section className="t-panel">
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('الطلب')}</th>
                  <th>{tr('العميل')}</th>
                  <th>{tr('المنطقة')}</th>
                  <th>{tr('المبلغ')}</th>
                  <th>{tr('الحالة')}</th>
                  <th>{tr('الإجراء')}</th>
                </tr>
              </thead>
              <tbody>
                {board.data.map((o) => (
                  <tr key={o.id}>
                    <td data-label={tr('الطلب')}>
                      <Link href={`/restaurant/orders/${o.id}`}>
                        {tr('طلب {number}', { number: o.number })}
                      </Link>
                      <div className="t-muted">
                        {tr('منذ {n} د', { n: minutesSince(o.openedAt) })}
                      </div>
                    </td>
                    <td data-label={tr('العميل')}>
                      {o.customerName}
                      <div className="t-muted" dir="ltr">
                        {o.phone}
                      </div>
                      <div className="t-muted">{o.address}</div>
                    </td>
                    <td data-label={tr('المنطقة')}>{o.zoneName ?? '—'}</td>
                    <td data-label={tr('المبلغ')}>
                      {o.total}
                      {o.status === 'paid' ? (
                        <div className="t-muted">{tr('مدفوعة')}</div>
                      ) : (
                        <div className="t-muted">{tr('يُحصَّل {amount}', { amount: o.unpaid })}</div>
                      )}
                    </td>
                    <td data-label={tr('الحالة')}>
                      <span className={`t-badge ${DELIVERY_STATE[o.state].tone}`}>
                        {tr(DELIVERY_STATE[o.state].text)}
                      </span>
                      {o.driverName ? <div className="t-muted">{o.driverName}</div> : null}
                      {o.state === 'out' && o.dispatchedAt ? (
                        <div className="t-muted">
                          {tr('منذ {n} د', { n: minutesSince(o.dispatchedAt) })}
                        </div>
                      ) : null}
                      {o.returnReason ? <div className="t-muted">{o.returnReason}</div> : null}
                      {o.cooking + o.unsent > 0 ? (
                        <div className="t-muted">
                          {tr('لم يجهز بعد: {n}', { n: o.cooking + o.unsent })}
                        </div>
                      ) : null}
                    </td>
                    <td data-label={tr('الإجراء')}>
                      {!may ? null : o.state === 'waiting' || o.state === 'returned' ? (
                        <div className="t-row">
                          <SelectField
                            label={tr('السائق')}
                            value={chosen[o.id] ?? o.driverId ?? ''}
                            onChange={(e) => setChosen((c) => ({ ...c, [o.id]: e.target.value }))}
                          >
                            <option value="">{tr('اختر')}</option>
                            {active.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </SelectField>
                          <button
                            type="button"
                            className="t-btn t-btn-primary"
                            disabled={busy || !(chosen[o.id] ?? o.driverId) || o.unsent > 0}
                            onClick={() =>
                              move(o.id, {
                                action: 'dispatch',
                                driverId: chosen[o.id] ?? o.driverId,
                              })
                            }
                          >
                            {tr('خرج للتوصيل')}
                          </button>
                        </div>
                      ) : o.state === 'out' ? (
                        <div className="t-row">
                          <button
                            type="button"
                            className="t-btn t-btn-primary"
                            disabled={busy}
                            onClick={() => move(o.id, { action: 'delivered' })}
                          >
                            {tr('سُلّم للعميل')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-secondary"
                            disabled={busy}
                            onClick={() => {
                              const reason = window.prompt(tr('لماذا لم يُسلّم؟'))?.trim();
                              if (reason) move(o.id, { action: 'returned', reason });
                            }}
                          >
                            {tr('رجع دون تسليم')}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost"
                          disabled={busy}
                          onClick={() => move(o.id, { action: 'reset' })}
                        >
                          {tr('تراجع عن التسليم')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
