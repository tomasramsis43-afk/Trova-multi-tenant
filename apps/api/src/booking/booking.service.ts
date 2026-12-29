import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { addDays, fmt, toDate } from '../accounting/dates.js';
import {
  canMove,
  clashes,
  fitsHours,
  freeStarts,
  isAway,
  periodsOverlap,
  weekdayOf,
  type Period,
  type Span,
  type Status,
} from './rules.js';

export interface NewBooking {
  providerId: string;
  date: string;
  /** Null: a walk-in who is here and waits their turn. */
  startMinute: number | null;
  duration?: number;
  followUp?: boolean;
  reason?: string | null;
  /** The clinic's link. Another activity adds its own beside it. */
  patientId?: string | null;
  /** The desk confirmed a time outside the working hours. */
  outsideHours?: boolean;
  /**
   * An emergency: seen now, whatever the doctor's hours, absences or other bookings say.
   * A walk-in only.
   */
  urgent?: boolean;
  /** Where the patient is, when it is not where the provider usually sits. */
  branchId?: string;
}

export interface Hours extends Period {
  weekday: number;
}

export interface NewAbsence {
  from: string;
  to: string;
  startMinute?: number;
  endMinute?: number;
}

/** Now on the company's own calendar and clock. */
export interface Now {
  date: string;
  minute: number;
}

const ABSENCE_MAX_DAYS = 366;
/** How far ahead the next free day is looked for. */
const NEXT_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Appointments for whoever can be booked: one queue per provider per day, no double booking. */
@Injectable()
export class BookingService {
  /** Every booking of one provider goes through here, so two never work from the same picture. */
  private async lockProvider(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM booking_providers WHERE id = ${id}::uuid FOR UPDATE`;
    const provider = await tx.bookingProvider.findUnique({ where: { id } });
    if (!provider) throw new NotFoundException({ code: 'PROVIDER_NOT_FOUND' });
    return provider;
  }

  private async expectFree(
    tx: TenantTx,
    providerId: string,
    date: Date,
    startMinute: number,
    duration: number,
    except?: string,
  ): Promise<void> {
    const others = await tx.booking.findMany({
      where: {
        providerId,
        date,
        startMinute: { not: null },
        status: { notIn: ['cancelled', 'no_show'] },
        id: except ? { not: except } : undefined,
      },
      select: { startMinute: true, duration: true },
    });
    const busy = others.map((o) => ({ startMinute: o.startMinute!, duration: o.duration }));
    if (clashes({ startMinute, duration }, busy)) {
      throw new ConflictException({ code: 'SLOT_TAKEN' });
    }
  }

  private async expectNotBooked(
    tx: TenantTx,
    providerId: string,
    date: Date,
    patientId: string,
  ): Promise<void> {
    const open = await tx.booking.count({
      where: {
        providerId,
        date,
        patientId,
        status: { in: ['booked', 'arrived', 'in_room'] },
        // An emergency visit is no appointment: it never stands in the way of one.
        emergency: { is: null },
      },
    });
    if (open) throw new ConflictException({ code: 'ALREADY_BOOKED' });
  }

  /** Away refuses always; outside the working hours only until the desk confirms it. */
  private async expectAtWork(
    tx: TenantTx,
    providerId: string,
    date: Date,
    wanted: Span | null,
    outsideHours = false,
  ): Promise<void> {
    const absences = await tx.bookingAbsence.findMany({
      where: { providerId, fromDate: { lte: date }, toDate: { gte: date } },
    });
    if (isAway(absences, wanted)) throw new ConflictException({ code: 'PROVIDER_AWAY' });
    if (!wanted || outsideHours) return;
    const hours = await tx.bookingHours.findMany({ where: { providerId } });
    const today = hours.filter((h) => h.weekday === weekdayOf(date));
    if (hours.length && !fitsHours(today, wanted)) {
      throw new ConflictException({ code: 'OUTSIDE_HOURS' });
    }
  }

  async create(tx: TenantTx, tenantId: string, userId: string, input: NewBooking) {
    const provider = await this.lockProvider(tx, input.providerId);
    if (!provider.isActive) throw new ConflictException({ code: 'PROVIDER_INACTIVE' });
    const date = toDate(input.date);
    if (input.startMinute === null && Math.abs(date.getTime() - Date.now()) > 2 * DAY_MS) {
      throw new BadRequestException({ code: 'WALK_IN_TODAY' });
    }
    const duration = input.duration ?? provider.slotMinutes;
    if (!input.urgent) {
      await this.expectAtWork(
        tx,
        provider.id,
        date,
        input.startMinute === null ? null : { startMinute: input.startMinute, duration },
        input.outsideHours,
      );
    }
    if (input.startMinute !== null) {
      await this.expectFree(tx, provider.id, date, input.startMinute, duration);
    }
    if (input.patientId && !input.urgent) {
      await this.expectNotBooked(tx, provider.id, date, input.patientId);
    }
    const last = await tx.booking.aggregate({
      where: { providerId: provider.id, date },
      _max: { queueNo: true },
    });
    const walkIn = input.startMinute === null;
    return tx.booking.create({
      data: {
        tenantId,
        providerId: provider.id,
        branchId: input.branchId ?? provider.branchId,
        patientId: input.patientId ?? null,
        date,
        startMinute: input.startMinute,
        duration,
        queueNo: (last._max.queueNo ?? 0) + 1,
        status: input.urgent ? 'in_room' : walkIn ? 'arrived' : 'booked',
        arrivedAt: walkIn ? new Date() : null,
        followUp: input.followUp ?? false,
        reason: input.reason ?? null,
        createdBy: userId,
      },
    });
  }

  private async lockBooking(tx: TenantTx, id: string) {
    const found = await tx.booking.findUnique({ where: { id }, select: { providerId: true } });
    if (!found) throw new NotFoundException({ code: 'BOOKING_NOT_FOUND' });
    await this.lockProvider(tx, found.providerId);
    return (await tx.booking.findUnique({ where: { id } }))!;
  }

  /** Another provider takes the booking over, at the end of their queue of that day. */
  async handover(tx: TenantTx, id: string, providerId: string): Promise<void> {
    const found = await tx.booking.findUnique({ where: { id }, select: { providerId: true } });
    if (!found) throw new NotFoundException({ code: 'BOOKING_NOT_FOUND' });
    // Always in the same order, so two handovers crossing each other do not deadlock.
    for (const each of [found.providerId, providerId].sort()) await this.lockProvider(tx, each);
    const provider = await tx.bookingProvider.findUniqueOrThrow({ where: { id: providerId } });
    if (!provider.isActive) throw new ConflictException({ code: 'PROVIDER_INACTIVE' });
    const { date } = await tx.booking.findUniqueOrThrow({ where: { id }, select: { date: true } });
    const last = await tx.booking.aggregate({
      where: { providerId, date },
      _max: { queueNo: true },
    });
    await tx.booking.update({
      where: { id },
      data: { providerId, queueNo: (last._max.queueNo ?? 0) + 1 },
    });
  }

  async move(tx: TenantTx, id: string, to: Status) {
    const booking = await this.lockBooking(tx, id);
    if (!canMove(booking.status, to)) {
      throw new ConflictException({ code: 'BOOKING_STATUS', status: booking.status });
    }
    // A walk-in has no time to go back to.
    if (to === 'booked' && booking.startMinute === null) {
      throw new ConflictException({ code: 'BOOKING_STATUS', status: booking.status });
    }
    // Taking back a cancellation of the slot someone else now holds is not possible.
    if (booking.status === 'no_show' && booking.startMinute !== null) {
      await this.expectFree(
        tx,
        booking.providerId,
        booking.date,
        booking.startMinute,
        booking.duration,
        id,
      );
    }
    return tx.booking.update({
      where: { id },
      data: {
        status: to,
        arrivedAt:
          to === 'booked' ? null : to === 'arrived' && !booking.arrivedAt ? new Date() : undefined,
      },
    });
  }

  async reschedule(
    tx: TenantTx,
    id: string,
    date: string,
    startMinute: number,
    outsideHours = false,
  ) {
    const booking = await this.lockBooking(tx, id);
    if (booking.status !== 'booked') {
      throw new ConflictException({ code: 'BOOKING_STATUS', status: booking.status });
    }
    if (startMinute < 0 || startMinute > 1439) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    }
    const day = toDate(date);
    const wanted = { startMinute, duration: booking.duration };
    await this.expectAtWork(tx, booking.providerId, day, wanted, outsideHours);
    await this.expectFree(tx, booking.providerId, day, startMinute, booking.duration, id);
    if (booking.patientId && day.getTime() !== booking.date.getTime()) {
      await this.expectNotBooked(tx, booking.providerId, day, booking.patientId);
    }
    let queueNo = booking.queueNo;
    if (day.getTime() !== booking.date.getTime()) {
      const last = await tx.booking.aggregate({
        where: { providerId: booking.providerId, date: day },
        _max: { queueNo: true },
      });
      queueNo = (last._max.queueNo ?? 0) + 1;
    }
    return tx.booking.update({ where: { id }, data: { date: day, startMinute, queueNo } });
  }

  /** Working hours, and the absences that are not over yet. */
  async schedule(tx: TenantTx, providerId: string, today: string) {
    const hours = await tx.bookingHours.findMany({
      where: { providerId },
      orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }],
      select: { weekday: true, startMinute: true, endMinute: true },
    });
    const absences = await tx.bookingAbsence.findMany({
      where: { providerId, toDate: { gte: toDate(today) } },
      orderBy: [{ fromDate: 'asc' }, { startMinute: 'asc' }],
    });
    return {
      hours,
      absences: absences.map((a) => ({
        id: a.id,
        from: fmt(a.fromDate),
        to: fmt(a.toDate),
        startMinute: a.startMinute,
        endMinute: a.endMinute,
      })),
    };
  }

  /** Replaces the whole week. Bookings already made stay as they are. */
  async setHours(tx: TenantTx, tenantId: string, providerId: string, hours: Hours[]) {
    if (periodsOverlap(hours)) throw new ConflictException({ code: 'HOURS_OVERLAP' });
    await this.lockProvider(tx, providerId);
    await tx.bookingHours.deleteMany({ where: { providerId } });
    await tx.bookingHours.createMany({
      data: hours.map((h) => ({ ...h, tenantId, providerId })),
    });
  }

  /** Records an absence and names the booked appointments it hits, for the desk to move. */
  async addAbsence(
    tx: TenantTx,
    tenantId: string,
    userId: string,
    providerId: string,
    input: NewAbsence,
    now: Now,
  ) {
    const from = toDate(input.from);
    const to = toDate(input.to);
    if (from > to) throw new BadRequestException({ code: 'DATE_RANGE' });
    if (to.getTime() - from.getTime() >= ABSENCE_MAX_DAYS * DAY_MS) {
      throw new BadRequestException({ code: 'ABSENCE_TOO_LONG' });
    }
    const startMinute = input.startMinute ?? null;
    const endMinute = input.endMinute ?? null;
    if (input.to < now.date || (input.to === now.date && (endMinute ?? 1440) <= now.minute)) {
      throw new BadRequestException({ code: 'ABSENCE_PAST' });
    }
    await this.lockProvider(tx, providerId);
    const near = await tx.bookingAbsence.findMany({
      where: { providerId, fromDate: { lte: to }, toDate: { gte: from } },
    });
    const wanted =
      startMinute === null ? null : { startMinute, duration: endMinute! - startMinute };
    if (near.some((a) => wanted === null || isAway([a], wanted))) {
      throw new ConflictException({ code: 'ABSENCE_OVERLAP' });
    }
    const row = await tx.bookingAbsence.create({
      data: {
        tenantId,
        providerId,
        fromDate: from,
        toDate: to,
        startMinute,
        endMinute,
        createdBy: userId,
      },
    });
    const today = toDate(now.date);
    const booked = await tx.booking.findMany({
      where: { providerId, status: 'booked', date: { gte: from > today ? from : today, lte: to } },
      orderBy: [{ date: 'asc' }, { startMinute: 'asc' }],
    });
    const affected = booked.filter((b) =>
      isAway(
        [row],
        b.startMinute === null ? null : { startMinute: b.startMinute, duration: b.duration },
      ),
    );
    return { id: row.id, affected };
  }

  async removeAbsence(tx: TenantTx, id: string): Promise<void> {
    const found = await tx.bookingAbsence.findUnique({ where: { id } });
    if (!found) throw new NotFoundException({ code: 'ABSENCE_NOT_FOUND' });
    await this.lockProvider(tx, found.providerId);
    const { count } = await tx.bookingAbsence.deleteMany({ where: { id } });
    if (!count) throw new NotFoundException({ code: 'ABSENCE_NOT_FOUND' });
  }

  /**
   * Free start times of one day, and when there are none, the next day that has one.
   * `except` is a booking being moved: its own time counts as free and its length is kept.
   */
  async slots(tx: TenantTx, providerId: string, date: string, now: Now, except?: string) {
    const provider = await tx.bookingProvider.findUnique({ where: { id: providerId } });
    if (!provider) throw new NotFoundException({ code: 'PROVIDER_NOT_FOUND' });
    const first = toDate(date);
    const last = addDays(first, NEXT_DAYS);
    const hours = await tx.bookingHours.findMany({ where: { providerId } });
    const absences = await tx.bookingAbsence.findMany({
      where: { providerId, fromDate: { lte: last }, toDate: { gte: first } },
    });
    const bookings = await tx.booking.findMany({
      where: {
        providerId,
        date: { gte: first, lte: last },
        startMinute: { not: null },
        status: { notIn: ['cancelled', 'no_show'] },
      },
      select: { id: true, date: true, startMinute: true, duration: true },
    });
    const moving = except
      ? await tx.booking.findFirst({
          where: { id: except, providerId },
          select: { duration: true },
        })
      : null;
    const awayOn = (day: Date) => absences.filter((a) => a.fromDate <= day && a.toDate >= day);
    const freeOn = (day: Date) => {
      const key = fmt(day);
      return freeStarts({
        periods: hours.filter((h) => h.weekday === weekdayOf(day)),
        step: provider.slotMinutes,
        duration: moving?.duration ?? provider.slotMinutes,
        taken: bookings
          .filter((b) => b.id !== except && b.date.getTime() === day.getTime())
          .map((b) => ({ startMinute: b.startMinute!, duration: b.duration })),
        absences: awayOn(day),
        from: key < now.date ? 1440 : key === now.date ? now.minute : 0,
      });
    };
    const scheduled = hours.length > 0;
    const slots = freeOn(first);
    let next: string | null = null;
    for (let i = 1; scheduled && !slots.length && !next && i <= NEXT_DAYS; i += 1) {
      const day = addDays(first, i);
      if (freeOn(day).length) next = fmt(day);
    }
    return { scheduled, away: awayOn(first).some((a) => a.startMinute === null), slots, next };
  }
}
