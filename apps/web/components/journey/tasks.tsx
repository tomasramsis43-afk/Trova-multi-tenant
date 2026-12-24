'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { compare } from '@trova/money';
import { daysBetween, eventAction, money, type CashTimeline } from '../../lib/cash-timeline';
import { currencyLabel, formatDate, formatDateTime } from '../../lib/format';
import { today } from '../../lib/ledger';
import { journeyOf } from '../../lib/journey';
import { can, canCompany, type Access } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { loadDecisions, type Decision } from '../home/decisions';
import { qty, type OrderRow, type Requirement } from '../manufacturing/data';
import type { ProjectRow } from '../projects/data';
import { ReminderDialog, type Reminder } from '../sales/reminder-dialog';
import { Loading } from '../ui';
import { projectsToClaim } from './use-setup';
import { tr } from '../../lib/i18n';

const ROWS = 5;

/** At most `max` rows, taken in turn so that no kind hides the others, in the order of the kinds. */
export function pickInTurn<T>(groups: T[][], max: number): T[] {
  const taken = groups.map(() => 0);
  let total = 0;
  for (let round = 0; total < max && groups.some((g) => round < g.length); round++) {
    for (let i = 0; i < groups.length && total < max; i++) {
      if (round < groups[i]!.length) {
        taken[i]!++;
        total++;
      }
    }
  }
  return groups.flatMap((g, i) => g.slice(0, taken[i]));
}

interface Task {
  key: string;
  title: string;
  note: string | null;
  action: string;
  href?: string;
  remind?: Reminder;
}

/** A shop's day: what is running out, and a drawer left open. */
async function retailTasks(access: Access): Promise<Task[]> {
  if (journeyOf(access.company.sector)?.kind !== 'retail') return [];
  const [low, shifts] = await Promise.all([
    access.modules.includes('inventory') && can(access, 'inventory.stock.view')
      ? api<{ sku: string; name?: string }[]>('/v1/inventory/reports/low-stock').catch(() => [])
      : [],
    access.modules.includes('pos') && can(access, 'pos.devices.manage')
      ? api<{ shifts: { id: string; device: string; openedAt: string }[] }>(
          '/v1/pos/shifts/open',
        ).then(
          (r) => r.shifts ?? [],
          () => [],
        )
      : [],
  ]);
  const out: Task[] = [];
  if (low.length) {
    out.push({
      key: 'low-stock',
      title: low.length === 1 ? tr('صنف قرب يخلص') : tr('{n} أصناف قربت تخلص', { n: low.length }),
      note: tr('أولها {item}', { item: low[0]!.name ?? low[0]!.sku }),
      href: can(access, 'purchases.orders.view') ? '/purchases/orders' : '/inventory/stock',
      action: can(access, 'purchases.orders.view') ? tr('اطلبها') : tr('افتح'),
    });
  }
  // Open since before today, by the clock here: a drawer nobody counted.
  const midnight = new Date().setHours(0, 0, 0, 0);
  for (const s of shifts.filter((x) => new Date(x.openedAt).getTime() < midnight)) {
    out.push({
      key: `shift-${s.id}`,
      title: tr('وردية لم تُقفل'),
      note: tr('{device}، مفتوحة من {date}', {
        device: s.device,
        date: formatDateTime(s.openedAt),
      }),
      href: '/pos-admin',
      action: tr('راجعها'),
    });
  }
  return out;
}

/** A factory's day: orders not finished, and materials the planned ones are short of. */
async function factoryTasks(access: Access): Promise<Task[]> {
  if (
    journeyOf(access.company.sector)?.kind !== 'factory' ||
    !access.modules.includes('manufacturing') ||
    !canCompany(access, 'manufacturing.orders.view')
  )
    return [];
  const [running, planned, needs] = await Promise.all(
    ['orders?status=in_progress', 'orders?status=planned', 'requirements'].map((path) =>
      api<unknown[]>(`/v1/manufacturing/${path}`).catch(() => []),
    ),
  );
  const out: Task[] = [];
  const order = (o: OrderRow, note: string, action: string) =>
    out.push({
      key: `order-${o.id}`,
      title: `${o.item.nameAr} (${qty(o.plannedQty)})`,
      note,
      href: `/manufacturing/orders/${o.id}`,
      action,
    });
  for (const o of (planned as OrderRow[]).filter((p) => p.plannedDate.slice(0, 10) < today())) {
    order(o, tr('متأخر، موعده {date}', { date: formatDate(o.plannedDate) }), tr('ابدأه'));
  }
  for (const o of running as OrderRow[]) {
    order(o, tr('قيد الإنتاج'), tr('أنهِه'));
  }
  const buys = access.modules.includes('purchases') && can(access, 'purchases.orders.view');
  for (const r of (needs as Requirement[]).filter((n) => compare(n.short, '0') > 0)) {
    out.push({
      key: `short-${r.itemId}-${r.warehouse.id}`,
      title: tr('{item} ناقص', { item: r.nameAr }),
      note: tr('محتاج {qty} {unit} للأوامر المخططة', { qty: qty(r.short), unit: r.baseUnit }),
      href: buys ? '/purchases/orders' : '/manufacturing/materials',
      action: buys ? tr('اطلبه') : tr('افتح'),
    });
  }
  return out;
}

/** «المطلوب منك»: each row is one thing to do, from data the company already has. */
export function Tasks({ timeline }: { timeline: CashTimeline | null }) {
  const { access } = useSession();
  const currency = currencyLabel(access.company.baseCurrency);
  const [found, setFound] = useState<{
    projects: ProjectRow[];
    decisions: Decision[];
    work: Task[];
  } | null>(null);
  const [reminding, setReminding] = useState<Reminder | null>(null);

  useEffect(() => {
    let stop = false;
    Promise.all([
      projectsToClaim(access).catch(() => [] as ProjectRow[]),
      loadDecisions(access.company.baseCurrency),
      retailTasks(access).catch(() => [] as Task[]),
      factoryTasks(access).catch(() => [] as Task[]),
    ]).then(
      ([projects, d, shop, factory]) =>
        !stop && setFound({ projects, decisions: d.items, work: [...shop, ...factory] }),
    );
    return () => {
      stop = true;
    };
  }, [access.companyId]);

  const late: Task[] = (timeline?.overdue.items ?? []).map((i) => ({
    key: `late-${i.id}`,
    title: tr('{party} متأخر في السداد', { party: i.party }),
    note: tr('باقي عليه {amount} {currency}', { amount: money(i.amount), currency }),
    action: tr('ذكّره'),
    remind: {
      invoiceId: i.id,
      customer: i.party,
      number: i.number,
      open: i.amount,
      dueDate: i.dueDate,
    },
  }));
  const owing: Task[] = (timeline?.upcoming ?? [])
    .filter((e) => e.kind === 'purchase_due' && daysBetween(timeline!.date, e.date) <= 7)
    .flatMap((e) => {
      const pay = can(access, 'purchases.payments.create');
      const id = e.count === 1 ? e.sourceId : null;
      const link = pay
        ? {
            href: `/purchases/payments?new=1${id ? `&invoice=${encodeURIComponent(id)}` : ''}`,
            action: tr('ادفع'),
          }
        : eventAction(e, access);
      if (!link) return [];
      const days = daysBetween(timeline!.date, e.date);
      return [
        {
          key: `pay-${e.key}`,
          title: e.party ?? tr('فواتير موردين'),
          note:
            days < 0
              ? tr('{amount} {currency} تأخر سدادها', {
                  amount: money(e.amount.replace('-', '')),
                  currency,
                })
              : days === 0
                ? tr('{amount} {currency} مستحقة اليوم', {
                    amount: money(e.amount.replace('-', '')),
                    currency,
                  })
                : tr('{amount} {currency} مستحقة قريبًا', {
                    amount: money(e.amount.replace('-', '')),
                    currency,
                  }),
          href: link.href,
          action: 'action' in link ? link.action : link.label,
        },
      ];
    });
  const claims: Task[] = (found?.projects ?? []).map((p) => ({
    key: `claim-${p.id}`,
    title: p.name,
    note: tr('جاهز لمستخلص جديد'),
    href: `/projects/${p.id}?tab=billing&claim=1`,
    action: tr('اعمله'),
  }));
  const others: Task[] = (found?.decisions ?? []).map((d) => ({ ...d }));
  const rows = pickInTurn([late, found?.work ?? [], owing, claims, others], ROWS);

  return (
    <section className="t-panel" aria-labelledby="h-tasks">
      <div className="t-panel-h">
        <h2 id="h-tasks">{tr('المطلوب منك')}</h2>
      </div>
      {found === null ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="t-panel-b t-muted">{tr('لا شيء مطلوب منك الآن.')}</p>
      ) : (
        <ul className="t-rows">
          {rows.map((r) => (
            <li key={r.key}>
              <span className="t-grow">
                <b>{r.title}</b>
                {r.note ? <small>{r.note}</small> : null}
              </span>
              {r.remind ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  aria-label={`${r.action}: ${r.title}`}
                  onClick={() => setReminding(r.remind!)}
                >
                  {r.action}
                </button>
              ) : (
                <Link
                  className="t-btn t-btn-secondary"
                  href={r.href!}
                  aria-label={`${r.action}: ${r.title}`}
                >
                  {r.action}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {reminding ? (
        <ReminderDialog reminder={reminding} onClose={() => setReminding(null)} />
      ) : null}
    </section>
  );
}
