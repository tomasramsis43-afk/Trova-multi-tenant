import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { BookingService, type NewBooking } from '../booking/booking.service.js';
import type { Status } from '../booking/rules.js';
import { ClinicBillingService } from './billing.service.js';
import { audit, type Ctx } from './common.js';

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly bookings: BookingService,
    private readonly billing: ClinicBillingService,
  ) {}

  /** One day, in the order the patients are to be seen. */
  async day(
    tx: TenantTx,
    ctx: Ctx,
    q: { date: string; doctorId?: string; mine: boolean },
    medical: boolean,
  ) {
    const rows = await tx.booking.findMany({
      where: {
        date: toDate(q.date),
        providerId: q.doctorId,
        patientId: { not: null },
        // Followed and closed from the emergency board.
        emergency: { is: null },
        provider: q.mine ? { userId: ctx.userId } : undefined,
      },
      include: {
        provider: { select: { id: true, name: true } },
        calls: { select: { calledAt: true }, orderBy: { calledAt: 'desc' }, take: 1 },
        patient: {
          select: { id: true, fileNo: true, name: true, phone: true, allergies: true },
        },
      },
      orderBy: [{ providerId: 'asc' }, { startMinute: 'asc' }, { queueNo: 'asc' }],
    });
    const unpaidTests = await this.billing.testsDue(
      tx,
      rows.map((b) => b.id),
    );
    const paid = await this.billing.paid(tx, rows);
    return rows.map((b) => ({
      id: b.id,
      startMinute: b.startMinute,
      duration: b.duration,
      queueNo: b.queueNo,
      status: b.status,
      followUp: b.followUp,
      reason: b.reason,
      arrivedAt: b.arrivedAt?.toISOString() ?? null,
      doctor: b.provider,
      calledAt: b.calls[0]?.calledAt.toISOString() ?? null,
      paid: paid.has(b.id),
      testsDue: unpaidTests.has(b.id),
      patient: {
        id: b.patient!.id,
        fileNo: b.patient!.fileNo,
        name: b.patient!.name,
        phone: b.patient!.phone,
        // A flag, not the text: the doctor opens the file to read it.
        hasAllergy: medical ? Boolean(b.patient!.allergies) : null,
      },
    }));
  }

  private async expectDoctor(tx: TenantTx, providerId: string): Promise<void> {
    if (!(await tx.clinicDoctor.count({ where: { providerId } }))) {
      throw new BadRequestException({ code: 'PROVIDER_NOT_FOUND' });
    }
  }

  async create(tx: TenantTx, ctx: Ctx, input: NewBooking & { patientId: string }) {
    await this.expectDoctor(tx, input.providerId);
    if (!(await tx.clinicPatient.count({ where: { id: input.patientId, isActive: true } }))) {
      throw new BadRequestException({ code: 'PATIENT_NOT_FOUND' });
    }
    const row = await this.bookings.create(tx, ctx.tenantId, ctx.userId, input);
    await audit(tx, ctx, 'appointment.create', 'booking', row.id);
    return { id: row.id, queueNo: row.queueNo };
  }

  private async expectNotEmergency(tx: TenantTx, bookingId: string): Promise<void> {
    if (await tx.clinicEmergency.count({ where: { bookingId } })) {
      throw new ConflictException({ code: 'EMERGENCY_BOOKING' });
    }
  }

  /** `fromEmergency`: the emergency board is closing its own case. */
  async move(tx: TenantTx, ctx: Ctx, id: string, to: Status, fromEmergency = false): Promise<void> {
    if (!fromEmergency) await this.expectNotEmergency(tx, id);
    if (to === 'cancelled' || to === 'no_show') {
      // Waits for a collection in progress, then refuses while the money is in the books.
      await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${id}::uuid FOR UPDATE`;
      if (await this.billing.billed(tx, id)) {
        throw new ConflictException({ code: 'FEE_REFUND_FIRST' });
      }
      // Nobody is coming for these; a result already in stays, and can still be collected.
      await tx.clinicOrder.updateMany({
        where: { bookingId: id, status: 'requested' },
        data: { status: 'cancelled' },
      });
    }
    await this.bookings.move(tx, id, to);
    await audit(tx, ctx, `appointment.${to}`, 'booking', id);
  }

  async reschedule(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    to: { date: string; startMinute: number; outsideHours?: boolean },
  ) {
    await this.expectNotEmergency(tx, id);
    await this.bookings.reschedule(tx, id, to.date, to.startMinute, to.outsideHours);
    await audit(tx, ctx, 'appointment.reschedule', 'booking', id);
  }
}
