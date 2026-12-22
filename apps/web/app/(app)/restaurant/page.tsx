'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { BranchPicker } from '../../../components/restaurant/branch-picker';
import {
  minutesSince,
  R,
  useBranch,
  useLive,
  type Area,
  type FloorTable,
  type OrderKind,
  type OrderRow,
} from '../../../components/restaurant/data';
import { OpenOrderDialog } from '../../../components/restaurant/open-order-dialog';
import { useMoney } from '../../../components/sales/common';
import { Alert, Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { can } from '../../../lib/nav';
import { orderPlace } from '../../../lib/pos/orders';
import { useSession } from '../../../lib/session';

export default function FloorPage() {
  const { access } = useSession();
  const router = useRouter();
  const { money } = useMoney();
  const manage = can(access, 'restaurant.orders.manage');
  const { branches, branchId, choose, error: branchError } = useBranch();
  const [opening, setOpening] = useState<{ kind: OrderKind; table?: FloorTable } | null>(null);
  const { data, error } = useLive(
    async () => {
      const [floor, orders] = await Promise.all([
        api<{ areas: Area[] }>(`${R}/floor?branchId=${branchId}`),
        api<OrderRow[]>(`${R}/orders?branchId=${branchId}&status=open`),
      ]);
      return { areas: floor.areas, away: orders.filter((o) => o.kind !== 'dine_in') };
    },
    branchId,
    10_000,
  );
  // A switched off table stays only while something is still on it.
  const areas = (data?.areas ?? []).map((a) => ({
    ...a,
    tables: a.tables.filter((t) => t.isActive || t.order),
  }));

  return (
    <>
      <div className="t-ph">
        <h1>الطاولات والطلبات</h1>
        <div className="t-row t-push">
          <BranchPicker branches={branches} value={branchId} onChange={choose} />
          {manage ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-lg"
                disabled={!branchId}
                onClick={() => setOpening({ kind: 'takeaway' })}
              >
                سفري
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-lg"
                disabled={!branchId}
                onClick={() => setOpening({ kind: 'delivery' })}
              >
                توصيل
              </button>
            </>
          ) : null}
        </div>
      </div>
      {(branchError ?? error) ? <Alert tone="bad" title={(branchError ?? error)!} /> : null}
      {!data ? (
        error || branchError ? null : (
          <Loading />
        )
      ) : (
        <>
          {data.away.length ? (
            <section className="t-panel" aria-label="سفري وتوصيل">
              <ul className="t-list">
                {data.away.map((o) => (
                  <li key={o.id}>
                    <Link href={`/restaurant/orders/${o.id}`} className="t-list-row rs-away">
                      <b>
                        طلب {o.number}، {orderPlace(o)}
                      </b>
                      <span className="t-muted">{o.customerName ?? o.phone ?? ''}</span>
                      <span className="t-muted">منذ {minutesSince(o.openedAt)} د</span>
                      {o.ready ? <span className="t-badge is-ok">جاهز {o.ready}</span> : null}
                      {o.unsent ? (
                        <span className="t-badge is-warn">لم يُرسل {o.unsent}</span>
                      ) : null}
                      <b className="t-num t-push">{o.total === null ? '' : money(o.total)}</b>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {areas.every((a) => !a.tables.length) ? (
            <section className="t-panel">
              <Empty title="لا توجد طاولات في هذا الفرع" icon="info">
                {can(access, 'restaurant.settings.manage') ? (
                  <Link href="/restaurant/setup">أضف المناطق والطاولات</Link>
                ) : (
                  'يضيفها من له صلاحية إعدادات المطعم.'
                )}
              </Empty>
            </section>
          ) : (
            areas
              .filter((a) => a.tables.length)
              .map((area) => (
                <section key={area.id} aria-label={area.name}>
                  <h2 className="rs-area">{area.name}</h2>
                  <div className="rs-tables">
                    {area.tables.map((t) => (
                      <TableTile
                        key={t.id}
                        table={t}
                        onOpen={manage ? () => setOpening({ kind: 'dine_in', table: t }) : null}
                      />
                    ))}
                  </div>
                </section>
              ))
          )}
        </>
      )}
      {opening && branchId ? (
        <OpenOrderDialog
          branchId={branchId}
          kind={opening.kind}
          table={opening.table}
          onClose={() => setOpening(null)}
          onOpened={(id) => router.push(`/restaurant/orders/${id}`)}
        />
      ) : null}
    </>
  );
}

function TableTile({ table, onOpen }: { table: FloorTable; onOpen: (() => void) | null }) {
  const { money } = useMoney();
  const o = table.order;
  if (!o) {
    return (
      <button type="button" className="rs-table" disabled={!onOpen} onClick={onOpen ?? undefined}>
        <b>{table.name}</b>
        <span className="t-muted">
          فارغة، <span className="t-num">{table.seats}</span> مقاعد
        </span>
      </button>
    );
  }
  return (
    <Link
      href={`/restaurant/orders/${o.id}`}
      className="rs-table"
      data-state={o.ready ? 'ready' : 'busy'}
    >
      <b>{table.name}</b>
      <span>
        طلب <span className="t-num">{o.number}</span>، منذ{' '}
        <span className="t-num">{minutesSince(o.openedAt)}</span> د
      </span>
      {o.total === null ? null : <b className="t-num">{money(o.total)}</b>}
      {o.ready ? <span className="t-badge is-ok">أصناف جاهزة {o.ready}</span> : null}
      {o.unsent ? <span className="t-badge is-warn">لم يُرسل {o.unsent}</span> : null}
    </Link>
  );
}
