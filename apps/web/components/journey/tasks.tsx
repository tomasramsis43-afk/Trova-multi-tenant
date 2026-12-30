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
import { buildsSites } from '../../lib/sector-screens';
import { SHOP, type OrderList, type OrderRow as ShopOrder, type Product } from '../shop-admin/data';
import { useSession } from '../../lib/session';
import { loadDecisions, type Decision } from '../home/decisions';
import { minutesSince, R, type OrderRow as RestaurantOrder } from '../restaurant/data';
import { orderTitleText } from '../../lib/pos/orders';
import { qty, type OrderRow, type Requirement } from '../manufacturing/data';
import type { OrderRow as MaintRow } from '../maintenance/data';
import { DIST, type Summary } from '../distribution/data';
import { PHARM, type ExpiryRow } from '../pharmacy/data';
import { RE, type DueRow, type LeaseRow } from '../real-estate/data';
import { CLN, clock, STATUS, type Appointment } from '../clinic/data';
import { CHECK, DEVICE_STATUS, type DueList } from '../clinic/equipment-data';
import {
  INCIDENT_SEVERITY,
  INCIDENT_TYPE,
  type IncidentRow,
  type MyAction,
} from '../clinic/quality-data';
import { HOTEL, type Board } from '../hotel/data';
import { daysLeft, FLEET, WARN_DAYS, type RentalRow, type Trip, type Vehicle } from '../fleet/data';
import { SCHOOL, type DueRow as FeeRow, type GroupRow } from '../school/data';
import type { OrderRow as PurchaseOrder } from '../purchases/types';
import type { ProjectRow } from '../projects/data';
import { GUARANTEES, TYPES, type Guarantees } from '../projects/guarantee-data';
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
  /** The invoice behind it, so the same debt is not listed twice. */
  invoiceId?: string | null;
}

/** A restaurant's day: dishes waiting to be served, to be sent, and tables to close. */
async function restaurantTasks(access: Access): Promise<Task[]> {
  if (
    journeyOf(access.company.sector)?.kind !== 'restaurant' ||
    !access.modules.includes('restaurant') ||
    !can(access, 'restaurant.orders.view')
  )
    return [];
  const branches = await api<{ id: string }[]>(`${R}/branches`);
  const orders = (
    await Promise.all(
      branches.map((b) =>
        api<RestaurantOrder[]>(`${R}/orders?branchId=${b.id}&status=open`).catch(() => []),
      ),
    )
  ).flat();
  // What is waiting on someone first: plates on the pass, then orders not sent.
  const rank = (o: RestaurantOrder) => (o.ready ? 0 : o.unsent ? 1 : 2);
  return orders
    .sort((a, b) => rank(a) - rank(b) || a.openedAt.localeCompare(b.openedAt))
    .map((o) => ({
      key: `table-${o.id}`,
      title: orderTitleText(o),
      note: o.ready
        ? tr('أصناف جاهزة {n}', { n: o.ready })
        : o.unsent
          ? tr('لم يُرسل {n}', { n: o.unsent })
          : tr('مفتوح منذ {n} د', { n: minutesSince(o.openedAt) }),
      href: `/restaurant/orders/${o.id}`,
      action: o.ready ? tr('قدّمها') : o.unsent ? tr('أرسلها') : tr('افتحه'),
    }));
}

/** A shop's day, and a restaurant's: what is running out, and a drawer left open. */
async function retailTasks(access: Access): Promise<Task[]> {
  const kind = journeyOf(access.company.sector)?.kind;
  if (kind !== 'retail' && kind !== 'restaurant' && kind !== 'service') return [];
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
      title:
        low.length === 1
          ? tr('صنف أوشك على النفاد')
          : tr('{n} أصناف أوشكت على النفاد', { n: low.length }),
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

const HANDOVER_DAYS = 30;

/** A repair shop's day: devices to hand over and charge, then the work still open. */
async function serviceTasks(access: Access): Promise<Task[]> {
  if (
    journeyOf(access.company.sector)?.kind !== 'service' ||
    !access.modules.includes('maintenance')
  )
    return [];
  const mayBill =
    access.modules.includes('sales') &&
    canCompany(access, 'maintenance.orders.manage') &&
    can(access, 'sales.invoices.create');
  const [finished, open] = await Promise.all([
    mayBill
      ? api<MaintRow[]>('/v1/maintenance/orders?status=done&unbilled=true').catch(() => [])
      : [],
    api<MaintRow[]>('/v1/maintenance/orders?status=active').catch(() => []),
  ]);
  const task = (o: MaintRow, note: string, action: string): Task => ({
    key: `mnt-${o.id}`,
    title: `${o.equipment.name}: ${o.title}`,
    note,
    href: `/maintenance/orders/${o.id}`,
    action,
  });
  // An old order, or one with nothing to charge, stops being asked about.
  const recent = finished.filter(
    (o) => o.finishedOn && daysBetween(o.finishedOn, today()) <= HANDOVER_DAYS,
  );
  return [
    ...recent.map((o) => ({
      ...task(o, tr('جاهز للتسليم'), tr('التسليم والمحاسبة')),
      key: `ready-${o.id}`,
    })),
    ...open.map((o) =>
      o.status === 'in_progress'
        ? task(o, o.overdue ? tr('متأخر') : tr('تحت الإصلاح'), tr('أنهِه'))
        : task(o, o.overdue ? tr('متأخر') : tr('في الانتظار'), tr('ابدأه')),
    ),
  ];
}

/** A clinic's day: who is with the doctor, who is waiting, and who has not come yet. */
async function clinicTasks(access: Access): Promise<Task[]> {
  if (
    journeyOf(access.company.sector)?.kind !== 'clinic' ||
    !access.modules.includes('clinic') ||
    !canCompany(access, 'clinic.appointments.view')
  )
    return [];
  const rows = await api<Appointment[]>(`${CLN}/appointments?date=${today()}`);
  const order = ['in_room', 'arrived', 'booked'];
  return rows
    .filter((r) => order.includes(r.status))
    .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
    .map((r) => ({
      key: `appt-${r.id}`,
      title: r.patient.name,
      note: `${tr(STATUS[r.status].text)} · ${r.doctor.name}${
        r.startMinute === null ? '' : ` · ${clock(r.startMinute)}`
      }`,
      href: '/clinic',
      action: tr('افتح المواعيد'),
    }));
}

/** Devices owing a check or not working, corrective actions given to you, unread reports. */
async function careQualityTasks(access: Access): Promise<Task[]> {
  if (journeyOf(access.company.sector)?.kind !== 'clinic' || !access.modules.includes('clinic'))
    return [];
  const [due, actions, fresh] = await Promise.all([
    canCompany(access, 'clinic.equipment.manage')
      ? api<DueList>(`${CLN}/devices-due?within=7`).catch(() => null)
      : null,
    api<MyAction[]>(`${CLN}/quality-actions/mine`).catch(() => []),
    canCompany(access, 'clinic.quality.manage')
      ? api<IncidentRow[]>(`${CLN}/incidents?status=new`).catch(() => [])
      : [],
  ]);
  const devices: Task[] = [
    ...(due?.down ?? []).map((d) => ({
      key: `device-${d.id}`,
      title: d.name,
      note: tr(DEVICE_STATUS[d.status].text),
      href: `/clinic/equipment/${d.id}`,
      action: tr('افتح'),
    })),
    ...(due?.checks ?? []).map((c) => ({
      key: `check-${c.device.id}-${c.kind}`,
      title: c.device.name,
      note: `${tr(CHECK[c.kind])} · ${formatDate(c.nextDue)}`,
      href: `/clinic/equipment/${c.device.id}`,
      action: tr('افتح'),
    })),
  ];
  const mine: Task[] = actions.map((a) => ({
    key: `action-${a.id}`,
    title: a.text,
    note: `${a.incident} · ${formatDate(a.dueDate)}`,
    href: '/clinic/quality',
    action: tr('افتح'),
  }));
  const reports: Task[] = fresh.map((r) => ({
    key: `incident-${r.id}`,
    title: `${r.number} · ${tr(INCIDENT_TYPE[r.type])}`,
    note: tr(INCIDENT_SEVERITY[r.severity]),
    href: `/clinic/quality/${r.id}`,
    action: tr('راجعه'),
  }));
  return pickInTurn([reports, mine, devices], ROWS);
}

/** A distribution company's day: which reps still have shops to visit. */
async function distributionTasks(access: Access): Promise<Task[]> {
  if (
    journeyOf(access.company.sector)?.kind !== 'distribution' ||
    !access.modules.includes('distribution') ||
    !canCompany(access, 'distribution.visits.view')
  )
    return [];
  const { reps } = await api<Summary>(`${DIST}/summary`);
  return reps
    .filter((r) => r.planned > r.visited)
    .map((r) => ({
      key: `rep-${r.id}`,
      title: r.name,
      note: tr('زار {done} من {all}', { done: r.visited, all: r.planned }),
      href: '/distribution',
      action: tr('افتح الزيارات'),
    }));
}

/** How long before a lease ends it is time to renew it or find the next tenant. */
const RENEW_DAYS = 60;

/** A property office's day: rent and instalments owed, then leases about to end. */
async function propertyTasks(access: Access): Promise<Task[]> {
  if (
    journeyOf(access.company.sector)?.kind !== 'property' ||
    !access.modules.includes('real_estate')
  )
    return [];
  const rents = can(access, 'realestate.leases.view');
  const [due, leases] = await Promise.all([
    rents || can(access, 'realestate.sales.view')
      ? api<DueRow[]>(`${RE}/due?days=7`).catch(() => [])
      : [],
    rents
      ? api<LeaseRow[]>(`${RE}/leases?status=active&endingWithin=${RENEW_DAYS}`).catch(() => [])
      : [],
  ]);
  const currency = currencyLabel(access.company.baseCurrency);
  const owed: Task[] = due.map((d) => ({
    key: `due-${d.id}`,
    invoiceId: d.invoiceId,
    title: `${d.tenant}: ${d.property} ${d.unit}`,
    note: d.overdue
      ? tr('متأخر {amount} {currency}', { amount: money(d.open), currency })
      : tr('{amount} {currency} يوم {date}', {
          amount: money(d.open),
          currency,
          date: formatDate(d.dueDate),
        }),
    href: '/realestate/due',
    action: can(access, 'realestate.collect') ? tr('تحصيل') : tr('افتح'),
  }));
  const ending: Task[] = leases.map((l) => ({
    key: `ending-${l.id}`,
    title: `${l.tenant}: ${l.property} ${l.unit}`,
    note: tr('العقد ينتهي {date}', { date: formatDate(l.endDate) }),
    href: `/realestate/leases/${l.id}`,
    action: tr('راجعه'),
  }));
  return pickInTurn([owed, ending], ROWS);
}

/** A hotel's day: who is due to arrive and leave, and the rooms still to be cleaned. */
async function lodgingTasks(access: Access): Promise<Task[]> {
  if (journeyOf(access.company.sector)?.kind !== 'lodging' || !access.modules.includes('hotel'))
    return [];
  if (!can(access, 'hotel.rooms.view')) return [];
  const { today, rooms } = await api<Board>(`${HOTEL}/board`);
  // Who may only clean sees rooms, not who is coming or leaving.
  const desk = can(access, 'hotel.reservations.view');
  const name = (room: string, guest: string | undefined) =>
    guest ? tr('غرفة {room}: {guest}', { room, guest }) : tr('غرفة {room}', { room });
  const link = (id: string | undefined) => (id ? `/hotel/reservations/${id}` : '/hotel');
  const leaving: Task[] = rooms
    .filter((r) => desk && r.occupied && r.stay && r.stay.departure <= today)
    .map((r) => ({
      key: `leave-${r.id}`,
      title: name(r.number, r.stay!.guest),
      note: tr('مغادر اليوم'),
      href: link(r.stay!.id),
      action: tr('افتح'),
    }));
  const coming: Task[] = rooms
    .filter((r) => desk && r.arriving && r.arriving.arrival <= today)
    .map((r) => ({
      key: `arrive-${r.id}`,
      title: name(r.number, r.arriving!.guest),
      note: r.arriving!.arrival < today ? tr('متأخر عن الوصول') : tr('يصل اليوم'),
      href: link(r.arriving!.id),
      action: r.arriving!.arrival < today ? tr('افتح') : tr('تسجيل الوصول'),
    }));
  const dirty: Task[] = rooms
    .filter((r) => !r.occupied && r.state === 'dirty')
    .map((r) => ({
      key: `clean-${r.id}`,
      title: tr('غرفة {room}', { room: r.number }),
      note: tr('تحتاج تنظيف'),
      href: '/hotel',
      action: tr('افتح'),
    }));
  return pickInTurn([leaving, coming, dirty], ROWS);
}

/** Letters of guarantee that ran out or are about to, to be extended or asked back. */
async function guaranteeTasks(access: Access): Promise<Task[]> {
  if (
    !buildsSites(access.company.sector) ||
    !access.modules.includes('projects') ||
    !can(access, 'projects.finance.view') ||
    !can(access, 'projects.projects.view_all')
  ) {
    return [];
  }
  const { items } = await api<Guarantees>(GUARANTEES);
  return (
    items
      .filter((g) => g.warning)
      // The nearest to today first: an old expired one must not hide one about to expire.
      .sort((a, b) => Math.abs(a.daysLeft) - Math.abs(b.daysLeft))
      .map((g) => ({
        key: `guarantee-${g.id}`,
        title: tr('خطاب ضمان {type} رقم {number}', { type: tr(TYPES[g.type]), number: g.number }),
        note:
          g.warning === 'expired'
            ? tr('انتهت صلاحيته {date}', { date: formatDate(g.expiryDate) })
            : tr('ينتهي {date}', { date: formatDate(g.expiryDate) }),
        href: '/projects/guarantees',
        action: tr('افتح'),
      }))
  );
}

/** A fleet's day: trips or cars due, and papers about to lapse. */
async function fleetTasks(access: Access): Promise<Task[]> {
  const kind = journeyOf(access.company.sector)?.kind;
  if ((kind !== 'transport' && kind !== 'rental') || !access.modules.includes('fleet')) return [];
  const now = today();
  const [trips, rentals, vehicles] = await Promise.all([
    kind === 'transport' && can(access, 'fleet.trips.view')
      ? api<Trip[]>(`${FLEET}/trips?open=true`).catch(() => [])
      : [],
    kind === 'rental' && can(access, 'fleet.rentals.view')
      ? api<RentalRow[]>(`${FLEET}/rentals?open=true`).catch(() => [])
      : [],
    can(access, 'fleet.vehicles.view') ? api<Vehicle[]>(`${FLEET}/vehicles`).catch(() => []) : [],
  ]);
  const due: Task[] = trips
    .filter((r) => r.status === 'started' || r.tripDate <= now)
    .map((r) => ({
      key: `trip-${r.id}`,
      title: tr('{plate}: من {from} إلى {to}', {
        plate: r.plate,
        from: r.origin,
        to: r.destination,
      }),
      note:
        r.status === 'started'
          ? tr('في الطريق')
          : r.tripDate < now
            ? tr('فات موعدها')
            : tr('موعدها اليوم'),
      href: '/fleet',
      action: tr('افتح'),
    }));
  const back: Task[] = rentals
    .filter((r) => r.status === 'active' && r.endDate <= now)
    .map((r) => ({
      key: `back-${r.id}`,
      title: `${r.plate}: ${r.customer}`,
      note: r.endDate < now ? tr('متأخرة عن الرجوع') : tr('موعد إعادتها اليوم'),
      href: `/fleet/rentals/${r.id}`,
      action: tr('افتح'),
    }));
  const out: Task[] = rentals
    .filter((r) => r.status === 'booked' && r.startDate <= now)
    .map((r) => ({
      key: `out-${r.id}`,
      title: `${r.plate}: ${r.customer}`,
      // Past its return date the server refuses the hand-over until the dates change.
      note: r.endDate <= now ? tr('انتهت مدة الحجز') : tr('موعد التسليم'),
      href: `/fleet/rentals/${r.id}`,
      action: tr('افتح'),
    }));
  const papers: Task[] = vehicles
    .filter(
      (v) =>
        v.status === 'active' &&
        [v.registrationExpiry, v.insuranceExpiry, v.inspectionExpiry].some(
          (d) => d && daysLeft(d, now) <= WARN_DAYS,
        ),
    )
    .map((v) => ({
      key: `papers-${v.id}`,
      title: `${v.plate}: ${v.name}`,
      note: [v.registrationExpiry, v.insuranceExpiry, v.inspectionExpiry].some(
        (d) => d && daysLeft(d, now) < 0,
      )
        ? tr('ورق السيارة منتهي')
        : tr('مستندات السيارة توشك على الانتهاء'),
      href: `/fleet/vehicles/${v.id}`,
      action: tr('افتح'),
    }));
  return pickInTurn([back, out, due, papers], ROWS);
}

/** A school's day: fees owed, and classes whose register is not taken yet. */
async function schoolTasks(access: Access): Promise<Task[]> {
  if (journeyOf(access.company.sector)?.kind !== 'education' || !access.modules.includes('school'))
    return [];
  const training = journeyOf(access.company.sector)?.training;
  const [due, groups] = await Promise.all([
    can(access, 'school.fees.view') ? api<FeeRow[]>(`${SCHOOL}/due?days=7`).catch(() => []) : [],
    can(access, 'school.attendance') ? api<GroupRow[]>(`${SCHOOL}/groups`).catch(() => []) : [],
  ]);
  const currency = currencyLabel(access.company.baseCurrency);
  const owed: Task[] = due.map((d) => ({
    key: `fee-${d.id}`,
    title: `${d.student}: ${d.group}`,
    note: d.overdue
      ? tr('متأخر {amount} {currency}', { amount: money(d.open), currency })
      : tr('{amount} {currency} يوم {date}', {
          amount: money(d.open),
          currency,
          date: formatDate(d.dueDate),
        }),
    href: '/school/due',
    action: can(access, 'school.collect') ? tr('تحصيل') : tr('افتح'),
  }));
  const registers: Task[] = groups
    .filter((g) => g.kind === 'class')
    .filter((g) => g.running && g.students > 0 && !g.attendanceToday)
    .map((g) => ({
      key: `register-${g.id}`,
      title: g.name,
      note: tr('لم يُسجَّل حضور اليوم بعد'),
      href: `/school/groups/${g.id}`,
      action: training ? tr('افتح الدورة') : tr('افتح الفصل'),
    }));
  return pickInTurn([owed, registers], ROWS);
}

/** A pharmacy's day: batches that are expired or will be soon. */
async function pharmacyTasks(access: Access): Promise<Task[]> {
  if (!access.modules.includes('pharmacy') || !canCompany(access, 'inventory.stock.view'))
    return [];
  const rows = await api<ExpiryRow[]>(`${PHARM}/expiry?days=30`);
  if (!rows.length) return [];
  const expired = rows.filter((r) => r.daysLeft < 0).length;
  return [
    {
      key: 'expiry',
      title: tr('أدوية منتهية أو توشك على الانتهاء'),
      note: expired
        ? tr('{n} تشغيلة، منها {expired} منتهية', { n: rows.length, expired })
        : tr('{n} تشغيلة خلال 30 يوم', { n: rows.length }),
      href: '/pharmacy/expiry',
      action: tr('افتح الصلاحية'),
    },
  ];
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
  for (const o of (planned as OrderRow[]).filter((p) => p.plannedDate.slice(0, 10) <= today())) {
    const late = o.plannedDate.slice(0, 10) < today();
    order(
      o,
      late ? tr('متأخر، موعده {date}', { date: formatDate(o.plannedDate) }) : tr('موعده اليوم'),
      tr('ابدأه'),
    );
  }
  for (const o of running as OrderRow[]) {
    order(o, tr('قيد الإنتاج'), tr('أنهِه'));
  }
  const buys = access.modules.includes('purchases') && can(access, 'purchases.orders.create');
  for (const r of (needs as Requirement[]).filter((n) => compare(n.short, '0') > 0)) {
    out.push({
      key: `short-${r.itemId}-${r.warehouse.id}`,
      title: tr('{item} ناقص', { item: r.nameAr }),
      note: tr('مطلوب {qty} {unit} للأوامر المخططة', { qty: qty(r.short), unit: r.baseUnit }),
      href: buys
        ? `/purchases/orders?need=1&warehouse=${r.warehouse.id}`
        : '/manufacturing/materials',
      action: buys ? tr('اطلبه') : tr('افتح'),
    });
  }
  return out;
}

/** A factory storekeeper's day: confirmed purchase orders whose goods have not all come in. */
async function receiveTasks(access: Access): Promise<Task[]> {
  if (
    journeyOf(access.company.sector)?.kind !== 'factory' ||
    !access.modules.includes('purchases') ||
    !can(access, 'purchases.receipts.create') ||
    !can(access, 'purchases.orders.view')
  )
    return [];
  const rows = await api<PurchaseOrder[]>('/v1/purchases/orders?status=confirmed&limit=200');
  return rows
    .filter((o) => o.received && o.received !== 'full')
    .map((o) => ({
      key: `receive-${o.id}`,
      title: tr('بضاعة من {supplier}', { supplier: o.supplierName }),
      note: o.number,
      href: `/purchases/receipts?order=${o.id}`,
      action: tr('استلمها'),
    }));
}

/** An online shop's day: orders to prepare, send and collect, and what has run out. */
async function shopTasks(access: Access): Promise<Task[]> {
  if (
    journeyOf(access.company.sector)?.kind !== 'online' ||
    !access.modules.includes('shop') ||
    !can(access, 'shop.orders.view')
  )
    return [];
  const of = (status: string) =>
    api<OrderList>(`${SHOP}/orders?status=${status}&limit=50`).then(
      (r) => r.rows,
      () => [] as ShopOrder[],
    );
  // Taking the money makes an invoice and a receipt: only for those who may do both.
  const collects =
    can(access, 'shop.orders.manage') &&
    can(access, 'sales.invoices.create') &&
    can(access, 'sales.invoices.post') &&
    can(access, 'sales.receipts.create');
  const [fresh, accepted, shipped, delivered, products] = await Promise.all([
    of('new'),
    of('accepted'),
    of('shipped'),
    of('delivered'),
    api<{ rows: Product[] }>(`${SHOP}/products?published=true&limit=200`).then(
      (r) => r.rows,
      () => [] as Product[],
    ),
  ]);
  // The oldest order has waited longest.
  const line = (rows: ShopOrder[], action: string, note: (o: ShopOrder) => string): Task[] =>
    [...rows]
      .sort((a, b) => a.number - b.number)
      .map((o) => ({
        key: `shop-${o.id}`,
        title: tr('طلب {number}: {name}', { number: o.number, name: o.customerName }),
        note: note(o),
        href: `/shop/orders/${o.id}`,
        action,
      }));
  const value = (o: ShopOrder) =>
    tr('{amount} {currency}', {
      amount: money(o.total),
      currency: currencyLabel(access.company.baseCurrency),
    });
  const out = products.filter(
    (p) => p.isStocked && !p.madeToOrder && p.available !== null && Number(p.available) <= 0,
  );
  return [
    ...line(fresh, tr('جهّزه'), value),
    ...line(accepted, tr('أرسله'), value),
    ...line(shipped, collects ? tr('التسليم والتحصيل') : tr('سلّمه'), value),
    // Handed over with no invoice: the money shows nowhere else.
    ...line(collects ? delivered.filter((o) => o.invoiced === false) : [], tr('تحصيل'), value),
    ...(out.length
      ? [
          {
            key: 'shop-out',
            title:
              out.length === 1
                ? tr('منتج نفد من المتجر')
                : tr('{n} منتجات نفدت من المتجر', { n: out.length }),
            note: tr('أولها {item}', { item: out[0]!.title ?? out[0]!.itemName }),
            href: '/shop/products',
            action: tr('افتح'),
          },
        ]
      : []),
  ];
}

/** «المطلوب منك»: each row is one thing to do, from data the company already has. */
export function Tasks({ timeline }: { timeline: CashTimeline | null }) {
  const { access } = useSession();
  const currency = currencyLabel(access.company.baseCurrency);
  const [found, setFound] = useState<{
    projects: ProjectRow[];
    decisions: Decision[];
    work: Task[];
    tables: Task[];
    ready: Task[];
  } | null>(null);
  const [reminding, setReminding] = useState<Reminder | null>(null);

  useEffect(() => {
    let stop = false;
    Promise.all([
      projectsToClaim(access).catch(() => [] as ProjectRow[]),
      loadDecisions(
        access.company.baseCurrency,
        // An online shop's orders are listed by where they stand now; the "new order" notices
        // would repeat them, or show one that is already delivered or cancelled.
        journeyOf(access.company.sector)?.kind === 'online' && can(access, 'shop.orders.view')
          ? (d) => d.href.startsWith('/shop/orders/')
          : undefined,
      ),
      retailTasks(access).catch(() => [] as Task[]),
      factoryTasks(access).catch(() => [] as Task[]),
      receiveTasks(access).catch(() => [] as Task[]),
      restaurantTasks(access).catch(() => [] as Task[]),
      serviceTasks(access).catch(() => [] as Task[]),
      shopTasks(access).catch(() => [] as Task[]),
      clinicTasks(access).catch(() => [] as Task[]),
      careQualityTasks(access).catch(() => [] as Task[]),
      distributionTasks(access).catch(() => [] as Task[]),
      pharmacyTasks(access).catch(() => [] as Task[]),
      propertyTasks(access).catch(() => [] as Task[]),
      lodgingTasks(access).catch(() => [] as Task[]),
      schoolTasks(access).catch(() => [] as Task[]),
      fleetTasks(access).catch(() => [] as Task[]),
      guaranteeTasks(access).catch(() => [] as Task[]),
    ]).then(
      ([
        projects,
        d,
        shop,
        factory,
        receiving,
        tables,
        repairs,
        orders,
        visits,
        care,
        rounds,
        expiring,
        properties,
        stays,
        classes,
        cars,
        guarantees,
      ]) =>
        !stop &&
        setFound({
          projects,
          decisions: d.items,
          tables,
          ready: repairs.filter((r) => r.key.startsWith('ready-')),
          work: [
            ...guarantees,
            ...care,
            ...visits,
            ...rounds,
            ...expiring,
            ...properties,
            ...stays,
            ...classes,
            ...cars,
            ...orders,
            ...repairs.filter((r) => !r.key.startsWith('ready-')),
            ...shop,
            ...receiving,
            ...factory,
          ],
        }),
    );
    return () => {
      stop = true;
    };
  }, [access.companyId]);

  // A rent already listed with «حصّل» is not listed again as a late invoice.
  const collecting = new Set((found?.work ?? []).map((t) => t.invoiceId));
  const overdue = (timeline?.overdue.items ?? []).filter((i) => !collecting.has(i.id));
  const late: Task[] = overdue.map((i) => ({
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
            action: tr('سداد'),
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
    action: tr('أنشئه'),
  }));
  const others: Task[] = (found?.decisions ?? []).map((d) => ({ ...d }));
  // Tables are their own kind, so a busy room does not hide the rest.
  const rows = pickInTurn(
    [late, found?.tables ?? [], found?.ready ?? [], found?.work ?? [], owing, claims, others],
    ROWS,
  );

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
