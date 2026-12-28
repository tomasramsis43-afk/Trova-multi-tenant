import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { liveInvoices } from '../projects/billed.js';
import { audit, isDuplicate, type Ctx } from './common.js';

export interface TestInput {
  name?: string;
  kind?: 'lab' | 'imaging';
  price?: string;
  isActive?: boolean;
}

/**
 * The lab and imaging list, what a doctor asked for, and the results. Requests and results are
 * medical: the doctor's side needs the records permissions, the technician's `clinic.lab.manage`,
 * which shows the request and no more of the file.
 */
@Injectable()
export class LabService {
  async tests(tx: TenantTx) {
    const rows = await tx.clinicTest.findMany({ orderBy: [{ kind: 'asc' }, { name: 'asc' }] });
    return rows.map((t) => ({
      id: t.id,
      name: t.name,
      kind: t.kind,
      price: t.price.toFixed(),
      isActive: t.isActive,
    }));
  }

  async createTest(
    tx: TenantTx,
    ctx: Ctx,
    input: TestInput & { name: string; kind: 'lab' | 'imaging' },
  ) {
    try {
      const row = await tx.clinicTest.create({
        data: { ...input, tenantId: ctx.tenantId },
        select: { id: true },
      });
      await audit(tx, ctx, 'test.create', 'clinic_test', row.id);
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'TEST_EXISTS' });
      throw err;
    }
  }

  async updateTest(tx: TenantTx, ctx: Ctx, id: string, input: TestInput): Promise<void> {
    if (!(await tx.clinicTest.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'TEST_NOT_FOUND' });
    }
    try {
      await tx.clinicTest.update({ where: { id }, data: input });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'TEST_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'test.update', 'clinic_test', id);
  }

  /** What was asked for at one appointment, with the results in. */
  async ofAppointment(tx: TenantTx, ctx: Ctx, bookingId: string) {
    // Who read results is kept, like who read the visit.
    await audit(tx, ctx, 'order.view', 'booking', bookingId);
    const rows = await tx.clinicOrder.findMany({
      where: { bookingId, status: { not: 'cancelled' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((o) => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      status: o.status,
      result: o.result,
      resultAt: o.resultAt?.toISOString() ?? null,
    }));
  }

  async request(tx: TenantTx, ctx: Ctx, bookingId: string, testIds: string[]): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const b = await tx.booking.findUnique({
      where: { id: bookingId },
      select: { status: true, patientId: true },
    });
    if (!b?.patientId) throw new NotFoundException({ code: 'APPOINTMENT_NOT_FOUND' });
    if (b.status !== 'arrived' && b.status !== 'in_room' && b.status !== 'done') {
      throw new ConflictException({ code: 'PATIENT_NOT_HERE' });
    }
    const tests = await tx.clinicTest.findMany({
      where: { id: { in: testIds }, isActive: true },
    });
    if (tests.length !== testIds.length) {
      throw new BadRequestException({ code: 'TEST_NOT_FOUND' });
    }
    // Asked twice by two presses: once is enough while the first still waits.
    const waiting = await tx.clinicOrder.count({
      where: { bookingId, testId: { in: testIds }, status: 'requested' },
    });
    if (waiting) throw new ConflictException({ code: 'TEST_ALREADY_REQUESTED' });
    await tx.clinicOrder.createMany({
      data: tests.map((t) => ({
        tenantId: ctx.tenantId,
        bookingId,
        patientId: b.patientId!,
        testId: t.id,
        name: t.name,
        kind: t.kind,
        price: t.price,
        createdBy: ctx.userId,
      })),
    });
    await audit(tx, ctx, 'order.request', 'booking', bookingId);
  }

  private async locked(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const o = await tx.clinicOrder.findUnique({ where: { id } });
    if (!o) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    return o;
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    // The appointment first, as the desk does: a collection in progress is waited for.
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id =
      (SELECT booking_id FROM clinic_orders WHERE id = ${id}::uuid) FOR UPDATE`;
    const o = await this.locked(tx, id);
    if (o.status !== 'requested') throw new ConflictException({ code: 'ORDER_CLOSED' });
    // Billed to the patient or to an insurer: either way the money comes back first.
    const claim = o.claimId
      ? await tx.clinicExtraClaim.findUnique({
          where: { id: o.claimId },
          select: { invoiceId: true },
        })
      : null;
    if ((await liveInvoices(tx, [o.invoiceId, claim?.invoiceId ?? null])).size) {
      throw new ConflictException({ code: 'FEE_REFUND_FIRST' });
    }
    await tx.clinicOrder.update({ where: { id }, data: { status: 'cancelled' } });
    await audit(tx, ctx, 'order.cancel', 'clinic_order', id);
  }

  /** The bench: what waits, or what was answered lately. */
  async queue(tx: TenantTx, ctx: Ctx, status: 'requested' | 'done') {
    const rows = await tx.clinicOrder.findMany({
      where: { status },
      include: {
        patient: { select: { fileNo: true, name: true } },
        booking: { select: { provider: { select: { name: true } } } },
      },
      // Newest first: a full list never hides what was just asked for.
      orderBy: status === 'requested' ? { createdAt: 'desc' } : { resultAt: 'desc' },
      take: 200,
    });
    await audit(tx, ctx, 'order.list', 'tenant', ctx.tenantId);
    return rows.map((o) => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      status: o.status,
      result: o.result,
      requestedAt: o.createdAt.toISOString(),
      patient: o.patient.name,
      fileNo: o.patient.fileNo,
      doctor: o.booking.provider.name,
    }));
  }

  /** Writing a result again corrects it; the audit log keeps who and when. */
  async result(tx: TenantTx, ctx: Ctx, id: string, text: string): Promise<void> {
    const o = await this.locked(tx, id);
    if (o.status === 'cancelled') throw new ConflictException({ code: 'ORDER_CLOSED' });
    await tx.clinicOrder.update({
      where: { id },
      data: { status: 'done', result: text, resultBy: ctx.userId, resultAt: new Date() },
    });
    await audit(tx, ctx, 'order.result', 'clinic_order', id);
  }
}
