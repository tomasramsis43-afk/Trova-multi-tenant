import { BadRequestException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, div, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { audit, iso, nightsBetween, plusDays, type Ctx } from './common.js';
import { dayText, type NightRates } from './pricing.js';

const LONGEST = 366;

function period(from: string, to: string) {
  const a = toDate(from);
  const b = toDate(to);
  const days = nightsBetween(a, b) + 1;
  if (days < 1 || days > LONGEST) throw new BadRequestException({ code: 'DATES_INVALID' });
  return { from: a, to: b, after: plusDays(b, 1), days };
}

@Injectable()
export class HotelReportsService {
  /**
   * Nights sold over the period against the nights there were to sell, and what was invoiced, net of credit notes.
   * A night belongs to the day it starts on.
   */
  async occupancy(tx: TenantTx, ctx: Ctx, scope: BranchScope, q: { from: string; to: string }) {
    const { from, to, after, days } = period(q.from, q.to);
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const stays = await tx.htlReservation.findMany({
      where: {
        status: { in: ['checked_in', 'checked_out'] },
        arrival: { lt: after },
        OR: [{ departure: { gt: from } }, { status: 'checked_in' }],
        ...branchWhere(scope),
      },
      select: {
        roomId: true,
        status: true,
        arrival: true,
        departure: true,
        nightlyRate: true,
        nightRates: true,
      },
    });
    let nights = 0;
    let rateSum = '0';
    const sold = new Set<string>();
    for (const s of stays) {
      // A guest who stayed past their day is still sleeping here.
      const end = s.status === 'checked_in' && today > s.departure ? today : s.departure;
      const first = s.arrival > from ? s.arrival : from;
      const n = nightsBetween(first, end < after ? end : after);
      const listed = s.nightRates as NightRates | null;
      for (let i = 0; i < n; i++) {
        const rate = listed?.[dayText(plusDays(first, i))] ?? s.nightlyRate.toFixed();
        rateSum = add(rateSum, rate);
      }
      nights += Math.max(n, 0);
      if (n > 0) sold.add(s.roomId);
    }
    // A room retired since it was sold still had nights to sell.
    const rooms = await tx.htlRoom.count({
      where: { OR: [{ isActive: true }, { id: { in: [...sold] } }], ...branchWhere(scope) },
    });
    const dated = { status: 'posted' as const, date: { gte: from, lte: to } };
    const invoiced = await tx.salesInvoice.findMany({
      where: dated,
      select: { id: true, total: true },
    });
    const credited = await tx.salesCreditNote.findMany({
      where: dated,
      select: { invoiceId: true, total: true },
    });
    const rent = await tx.htlRentInvoice.findMany({
      where: {
        invoiceId: { in: [...invoiced.map((i) => i.id), ...credited.map((n) => n.invoiceId)] },
      },
      select: { invoiceId: true, reservationId: true },
    });
    const rented = new Set(
      (
        await tx.htlReservation.findMany({
          where: { id: { in: rent.map((m) => m.reservationId) }, ...branchWhere(scope) },
          select: { id: true },
        })
      ).map((x) => x.id),
    );
    const ours = new Set(
      (
        await tx.htlReservation.findMany({
          where: {
            invoiceId: {
              in: [...invoiced.map((i) => i.id), ...credited.map((n) => n.invoiceId)],
            },
            ...branchWhere(scope),
          },
          select: { invoiceId: true },
        })
      ).map((r) => r.invoiceId!),
    );
    for (const m of rent) if (rented.has(m.reservationId)) ours.add(m.invoiceId);
    const invoices = invoiced.filter((i) => ours.has(i.id));
    const returned = add(
      '0',
      ...credited.filter((n) => ours.has(n.invoiceId)).map((n) => n.total.toFixed()),
    );
    const available = rooms * days;
    return {
      from: iso(from),
      to: iso(to),
      rooms,
      nightsSold: nights,
      nightsAvailable: available,
      occupancy: available ? Math.round((nights * 1000) / available) / 10 : 0,
      averageRate: nights ? div(rateSum, String(nights), 2) : '0',
      invoiced: sub(add('0', ...invoices.map((i) => i.total.toFixed())), returned),
      invoices: invoices.length,
    };
  }

  /** The guests who checked in over the period, with their identity papers. */
  async guests(tx: TenantTx, ctx: Ctx, scope: BranchScope, q: { from: string; to: string }) {
    const { from, after } = period(q.from, q.to);
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { timezone: true },
    });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    // A day either side covers every time zone; the company's own calendar decides below.
    const rows = await tx.htlReservation.findMany({
      where: {
        checkedInAt: { gte: plusDays(from, -1), lt: plusDays(after, 1) },
        ...branchWhere(scope),
      },
      orderBy: { checkedInAt: 'asc' },
    });
    const stays = rows.filter((r) => {
      const on = day.format(r.checkedInAt!);
      return on >= q.from && on <= q.to;
    });
    const ids = stays.map((r) => r.id);
    const guests = await tx.htlGuest.findMany({
      where: { reservationId: { in: ids } },
      orderBy: { createdAt: 'asc' },
    });
    const rooms = new Map(
      (
        await tx.htlRoom.findMany({
          where: { id: { in: stays.map((r) => r.roomId) } },
          select: { id: true, number: true },
        })
      ).map((r) => [r.id, r.number]),
    );
    const list = stays.flatMap((r) =>
      guests
        .filter((g) => g.reservationId === r.id)
        .map((g) => ({
          reservation: r.number,
          room: rooms.get(r.roomId) ?? '',
          name: g.name,
          idType: g.idType,
          idNumber: g.idNumber,
          nationality: g.nationality,
          checkedIn: day.format(r.checkedInAt!),
          departure: iso(r.departure),
        })),
    );
    await audit(tx, ctx, 'guests.export', 'tenant', ctx.tenantId, { ...q, count: list.length });
    return list;
  }
}
