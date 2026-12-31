import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add } from '@trova/money';
import { addDays, fmt, toDate } from '../accounting/dates.js';
import { phoneKey } from '../clinic/requests.service.js';
import type { BranchScope } from '../authz/branch-scope.js';
import { NotifyService } from '../notifications/notify.service.js';
import { lockFor } from '../website/common.js';
import { companyDay } from '../clinic/common.js';
import { audit, billOf, roomTaken, type Ctx } from './common.js';
import { listRates, priceList, roomTotal } from './pricing.js';
import { ReservationsService, type ReservationInput } from './reservations.service.js';

/** How far ahead a visitor may ask, and for how long. */
export const BOOKING_DAYS = 365;
export const BOOKING_NIGHTS = 60;
const OPEN_PER_PHONE = 5;
// Above this many waiting, a flood is likelier than a queue: the visitor is told to call.
const OPEN_PER_COMPANY = 200;

export async function webBookingsOn(tx: TenantTx, modules: Set<string>, tenantId: string) {
  if (!modules.has('hotel')) return false;
  const s = await tx.htlSettings.findUnique({
    where: { tenantId },
    select: { webBookings: true },
  });
  return s?.webBookings ?? false;
}

export interface WebBooking {
  name: string;
  phone: string;
  typeId: string;
  arrival: string;
  departure: string;
  guests: number;
  note: string | null;
}

const nightsOf = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 86_400_000);

@Injectable()
export class BookingRequestsService {
  constructor(
    private readonly reservations: ReservationsService,
    private readonly notices: NotifyService,
  ) {}

  // ---------- the visitor ----------

  private period(today: string, arrival: string, departure: string) {
    const from = toDate(arrival);
    const to = toDate(departure);
    const nights = nightsOf(from, to);
    if (
      arrival < today ||
      arrival > fmt(addDays(toDate(today), BOOKING_DAYS)) ||
      nights < 1 ||
      nights > BOOKING_NIGHTS
    ) {
      throw new BadRequestException({ code: 'DATE_RANGE' });
    }
    return { from, to, nights };
  }

  /** The room types with their price for the dates and whether one is free. No counts. */
  async form(tx: TenantTx, tenantId: string, arrival?: string, departure?: string) {
    const today = await companyDay(tx, tenantId);
    const first = arrival ?? today;
    const last = departure ?? fmt(addDays(toDate(first), 1));
    const { from, to, nights } = this.period(today, first, last);
    const types = await tx.htlRoomType.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });
    const branches = await tx.branch.findMany({ where: { isActive: true }, select: { id: true } });
    const rooms = await tx.htlRoom.findMany({
      where: {
        isActive: true,
        state: { not: 'out_of_order' },
        branchId: { in: branches.map((b) => b.id) },
      },
      select: { id: true, typeId: true },
    });
    const list = await priceList(tx);
    const settings = await tx.htlSettings.findUnique({ where: { tenantId } });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const todayDate = toDate(today);
    const out = [];
    for (const t of types) {
      const mine = rooms.filter((r) => r.typeId === t.id);
      // A type nobody can sleep in is not offered at all.
      if (!mine.length) continue;
      let available = false;
      for (const r of mine) {
        if (!(await roomTaken(tx, r.id, from, to, todayDate))) {
          available = true;
          break;
        }
      }
      const rates = Object.values(listRates(list, t.id, from, nights));
      const room = add('0', ...roomTotal(rates, baseCurrency));
      out.push({
        id: t.id,
        name: t.name,
        maxGuests: t.maxGuests,
        total: billOf({
          rates,
          charges: [],
          feePercent: settings?.feePercent.toFixed() ?? '0',
          currency: baseCurrency,
        }).total,
        room,
        available,
      });
    }
    return {
      today,
      last: fmt(addDays(toDate(today), BOOKING_DAYS)),
      maxNights: BOOKING_NIGHTS,
      arrival: first,
      departure: last,
      currency: baseCurrency,
      types: out.map(({ room: _room, ...t }) => t),
    };
  }

  /** Answers nothing about the phone: a number with enough open requests is silently kept out. */
  async receive(tx: TenantTx, tenantId: string, input: WebBooking): Promise<void> {
    const today = await companyDay(tx, tenantId);
    const { from, to } = this.period(today, input.arrival, input.departure);
    const type = await tx.htlRoomType.findFirst({
      where: { id: input.typeId, isActive: true },
      select: { maxGuests: true },
    });
    if (!type) throw new BadRequestException({ code: 'ROOM_TYPE_NOT_FOUND' });
    if (input.guests > type.maxGuests) throw new BadRequestException({ code: 'TOO_MANY_GUESTS' });
    const key = phoneKey(input.phone);
    await lockFor(tx, 'hotel_request', tenantId);
    // A request whose arrival has passed no longer holds the number back.
    const live = { status: 'pending', arrival: { gte: toDate(today) } };
    const open = await tx.htlBookingRequest.count({ where: { ...live, phoneKey: key } });
    if (open >= OPEN_PER_PHONE) return;
    if ((await tx.htlBookingRequest.count({ where: live })) >= OPEN_PER_COMPANY) {
      throw new HttpException({ code: 'REQUESTS_FULL' }, 429);
    }
    // One notice for a burst, not one for every request of it.
    const quiet = await tx.htlBookingRequest.count({
      where: { createdAt: { gt: new Date(Date.now() - 600_000) } },
    });
    await tx.htlBookingRequest.create({
      data: {
        tenantId,
        name: input.name,
        phone: input.phone,
        phoneKey: key,
        typeId: input.typeId,
        arrival: from,
        departure: to,
        guests: input.guests,
        note: input.note,
      },
      select: { id: true },
    });
    if (quiet) return;
    await this.notices.notify(
      tx,
      tenantId,
      await this.notices.holders(tx, tenantId, 'hotel.reservations.manage'),
      {
        kind: 'hotel.request',
        titleAr: 'طلب حجز جديد من الموقع',
        titleEn: 'New booking request from the website',
        link: '/hotel/requests',
      },
    );
  }

  // ---------- the desk ----------

  /** Pending first, the longest waiting at the top; then the latest decided. */
  async list(tx: TenantTx) {
    const pending = await tx.htlBookingRequest.findMany({
      where: { status: 'pending' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 400,
    });
    const decided = await tx.htlBookingRequest.findMany({
      where: { status: { not: 'pending' } },
      orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    const rows = [...pending, ...decided];
    const types = new Map((await tx.htlRoomType.findMany()).map((t) => [t.id, t.name]));
    const bookings = new Map(
      (
        await tx.htlReservation.findMany({
          where: { id: { in: rows.flatMap((r) => (r.reservationId ? [r.reservationId] : [])) } },
          select: { id: true, number: true, status: true, arrival: true, departure: true },
        })
      ).map((r) => [r.id, r]),
    );
    const booked = (r: { reservationId: string | null }) =>
      r.reservationId ? bookings.get(r.reservationId) : undefined;
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      name: r.name,
      phone: r.phone,
      typeId: r.typeId,
      type: types.get(r.typeId) ?? '',
      arrival: fmt(r.arrival),
      departure: fmt(r.departure),
      guests: r.guests,
      note: r.note,
      createdAt: r.createdAt.toISOString(),
      declineReason: r.declineReason,
      reservationId: r.reservationId,
      number: booked(r)?.number ?? null,
      booking: booked(r)
        ? {
            status: booked(r)!.status,
            arrival: fmt(booked(r)!.arrival),
            departure: fmt(booked(r)!.departure),
          }
        : null,
    }));
  }

  /** Every decision starts here, so a request is decided once. */
  private async expectPending(tx: TenantTx, id: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM htl_booking_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.htlBookingRequest.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!row) throw new NotFoundException({ code: 'REQUEST_NOT_FOUND' });
    if (row.status !== 'pending') throw new ConflictException({ code: 'REQUEST_DECIDED' });
  }

  async confirm(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: ReservationInput) {
    await this.expectPending(tx, id);
    const booked = await this.reservations.create(tx, ctx, scope, {
      ...input,
      source: 'موقع الفندق',
    });
    await tx.htlBookingRequest.update({
      where: { id },
      data: {
        status: 'confirmed',
        reservationId: booked.id,
        decidedBy: ctx.userId,
        decidedAt: new Date(),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'request.confirm', 'htl_booking_request', id, {
      reservationId: booked.id,
    });
    return booked;
  }

  async decline(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await this.expectPending(tx, id);
    await tx.htlBookingRequest.update({
      where: { id },
      data: {
        status: 'declined',
        declineReason: reason,
        decidedBy: ctx.userId,
        decidedAt: new Date(),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'request.decline', 'htl_booking_request', id);
  }

  // ---------- the switch ----------

  async settings(tx: TenantTx, tenantId: string) {
    const s = await tx.htlSettings.findUnique({
      where: { tenantId },
      select: { webBookings: true },
    });
    return {
      webBookings: s?.webBookings ?? false,
      // The company's day, so the desk does not propose an arrival that has passed.
      today: await companyDay(tx, tenantId),
      pending: await tx.htlBookingRequest.count({ where: { status: 'pending' } }),
    };
  }

  async saveSettings(tx: TenantTx, ctx: Ctx, webBookings: boolean) {
    await tx.htlSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, webBookings },
      update: { webBookings },
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'request.settings', 'tenant', ctx.tenantId, { webBookings });
    return { webBookings };
  }
}
