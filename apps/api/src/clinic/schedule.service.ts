import { Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { fmt } from '../accounting/dates.js';
import { BookingService, type Hours, type NewAbsence } from '../booking/booking.service.js';
import { audit, companyNow, type Ctx } from './common.js';

/** A doctor's working hours, absences and free times. The rules live in the booking engine. */
@Injectable()
export class ScheduleService {
  constructor(private readonly bookings: BookingService) {}

  private async expectDoctor(tx: TenantTx, providerId: string): Promise<void> {
    if (!(await tx.clinicDoctor.count({ where: { providerId } }))) {
      throw new NotFoundException({ code: 'PROVIDER_NOT_FOUND' });
    }
  }

  async get(tx: TenantTx, ctx: Ctx, id: string) {
    await this.expectDoctor(tx, id);
    const { date } = await companyNow(tx, ctx.tenantId);
    return this.bookings.schedule(tx, id, date);
  }

  async setHours(tx: TenantTx, ctx: Ctx, id: string, hours: Hours[]): Promise<void> {
    await this.expectDoctor(tx, id);
    await this.bookings.setHours(tx, ctx.tenantId, id, hours);
    await audit(tx, ctx, 'hours.update', 'clinic_doctor', id);
  }

  /** `names`: whether the caller may see whose appointments these are. */
  async addAbsence(tx: TenantTx, ctx: Ctx, id: string, input: NewAbsence, names: boolean) {
    await this.expectDoctor(tx, id);
    const now = await companyNow(tx, ctx.tenantId);
    const made = await this.bookings.addAbsence(tx, ctx.tenantId, ctx.userId, id, input, now);
    await audit(tx, ctx, 'absence.create', 'booking_absence', made.id, {
      doctorId: id,
      from: input.from,
      to: input.to,
    });
    const count = made.affected.length;
    if (!names) return { id: made.id, count, affected: [] };
    const patients = await tx.clinicPatient.findMany({
      where: { id: { in: made.affected.flatMap((b) => b.patientId ?? []) } },
      select: { id: true, name: true, phone: true },
    });
    const byId = new Map(patients.map((p) => [p.id, p]));
    return {
      id: made.id,
      count,
      affected: made.affected.flatMap((b) => {
        const patient = byId.get(b.patientId ?? '');
        if (!patient) return [];
        return [
          {
            id: b.id,
            date: fmt(b.date),
            startMinute: b.startMinute,
            patient: { name: patient.name, phone: patient.phone },
          },
        ];
      }),
    };
  }

  async removeAbsence(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.bookings.removeAbsence(tx, id);
    await audit(tx, ctx, 'absence.delete', 'booking_absence', id);
  }

  async slots(tx: TenantTx, ctx: Ctx, id: string, date: string, except?: string) {
    await this.expectDoctor(tx, id);
    const now = await companyNow(tx, ctx.tenantId);
    return this.bookings.slots(tx, id, date, now, except);
  }
}
