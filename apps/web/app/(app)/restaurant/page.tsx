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
import { QrRequests } from '../../../components/restaurant/qr-requests';
import { useMoney } from '../../../components/sales/common';
import { Alert, Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { can } from '../../../lib/nav';
import { orderTitleText } from '../../../lib/pos/orders';
import { useSession } from '../../../lib/session';
import { tr, trx } from '../../../lib/i18n';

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
        <h1>{tr('الطاولات والطلبات')}</h1>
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
                {tr('سفري')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-lg"
                disabled={!branchId}
                onClick={() => setOpening({ kind: 'delivery' })}
              >
                {tr('توصيل')}
              </button>
            </>
          ) : null}
        </div>
      </div>
      {(branchError ?? error) ? <Alert tone="bad" title={(branchError ?? error)!} /> : null}
      {branchId ? <QrRequests branchId={branchId} manage={manage} /> : null}
      {!data ? (
        error || branchError ? null : (
          <Loading />
        )
      ) : (
        <>
          {data.away.length ? (
            <section className="t-panel" aria-label={tr('سفري وتوصيل')}>
              <ul className="t-list">
                {data.away.map((o) => (
                  <li key={o.id}>
                    <Link href={`/restaurant/orders/${o.id}`} className="t-list-row rs-away">
                      <b>{orderTitleText(o)}</b>
                      <span className="t-muted">{o.customerName ?? o.phone ?? ''}</span>
                      <span className="t-muted">
                        {tr('منذ {n} د', { n: minutesSince(o.openedAt) })}
                      </span>
                      {o.ready ? (
                        <span className="t-badge is-ok">{tr('جاهز {n}', { n: o.ready })}</span>
                      ) : null}
                      {o.unsent ? (
                        <span className="t-badge is-warn">
                          {tr('لم يُرسل {n}', { n: o.unsent })}
                        </span>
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
              <Empty title={tr('لا توجد طاولات في هذا الفرع')} icon="info">
                {can(access, 'restaurant.settings.manage') ? (
                  <Link href="/restaurant/setup">{tr('أضف المناطق والطاولات')}</Link>
                ) : (
                  tr('يضيفها من له صلاحية إعدادات المطعم.')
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
          {trx(
            'فارغة، {seats} مقاعد',
            { seats: <span className="t-num">{table.seats}</span> },
            table.seats === 1 ? 'one' : undefined,
          )}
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
        {trx('طلب {number}، منذ {minutes} د', {
          number: <span className="t-num">{o.number}</span>,
          minutes: <span className="t-num">{minutesSince(o.openedAt)}</span>,
        })}
      </span>
      {o.total === null ? null : <b className="t-num">{money(o.total)}</b>}
      {o.ready ? (
        <span className="t-badge is-ok">{tr('أصناف جاهزة {n}', { n: o.ready })}</span>
      ) : null}
      {o.unsent ? (
        <span className="t-badge is-warn">{tr('لم يُرسل {n}', { n: o.unsent })}</span>
      ) : null}
    </Link>
  );
}
