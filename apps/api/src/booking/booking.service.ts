import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { canMove, clashes, type Status } from './rules.js';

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
}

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
      where: { providerId, date, patientId, status: { in: ['booked', 'arrived', 'in_room'] } },
    });
    if (open) throw new ConflictException({ code: 'ALREADY_BOOKED' });
  }

  async create(tx: TenantTx, tenantId: string, userId: string, input: NewBooking) {
    const provider = await this.lockProvider(tx, input.providerId);
    if (!provider.isActive) throw new ConflictException({ code: 'PROVIDER_INACTIVE' });
    const date = toDate(input.date);
    if (input.startMinute === null && Math.abs(date.getTime() - Date.now()) > 2 * DAY_MS) {
      throw new BadRequestException({ code: 'WALK_IN_TODAY' });
    }
    const duration = input.duration ?? provider.slotMinutes;
    if (input.startMinute !== null) {
      await this.expectFree(tx, provider.id, date, input.startMinute, duration);
    }
    if (input.patientId) await this.expectNotBooked(tx, provider.id, date, input.patientId);
    const last = await tx.booking.aggregate({
      where: { providerId: provider.id, date },
      _max: { queueNo: true },
    });
    const walkIn = input.startMinute === null;
    return tx.booking.create({
      data: {
        tenantId,
        providerId: provider.id,
        branchId: provider.branchId,
        patientId: input.patientId ?? null,
        date,
        startMinute: input.startMinute,
        duration,
        queueNo: (last._max.queueNo ?? 0) + 1,
        status: walkIn ? 'arrived' : 'booked',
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

  async reschedule(tx: TenantTx, id: string, date: string, startMinute: number) {
    const booking = await this.lockBooking(tx, id);
    if (booking.status !== 'booked') {
      throw new ConflictException({ code: 'BOOKING_STATUS', status: booking.status });
    }
    if (startMinute < 0 || startMinute > 1439) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    }
    const day = toDate(date);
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
}
