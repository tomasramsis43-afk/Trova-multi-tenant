import { createHash, randomBytes } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { audit, companyDay, expectBranch, type Ctx } from './common.js';

/** Calls shown on the screen: the latest and a few before it. */
const SHOWN = 5;

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

/** The waiting-queue call screen: calling a patient, and the links of the TV screens. */
@Injectable()
export class CallsService {
  async call(tx: TenantTx, ctx: Ctx, bookingId: string) {
    // Waits for a change of status in progress.
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const b = await tx.booking.findUnique({
      where: { id: bookingId },
      include: {
        emergency: { select: { id: true } },
        provider: { select: { doctor: { select: { roomLabel: true } } } },
      },
    });
    if (!b?.patientId || !b.provider.doctor) {
      throw new NotFoundException({ code: 'BOOKING_NOT_FOUND' });
    }
    if (b.emergency) throw new ConflictException({ code: 'EMERGENCY_BOOKING' });
    const today = await companyDay(tx, ctx.tenantId);
    if (b.date.getTime() !== toDate(today).getTime() || b.status !== 'arrived') {
      throw new ConflictException({ code: 'NOT_WAITING' });
    }
    const row = await tx.clinicCall.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: b.branchId,
        bookingId,
        providerId: b.providerId,
        date: b.date,
        ticketNo: b.queueNo,
        room: b.provider.doctor.roomLabel,
        calledBy: ctx.userId,
      },
    });
    await audit(tx, ctx, 'appointment.call', 'booking', bookingId);
    return { ticket: row.ticketNo, calledAt: row.calledAt.toISOString() };
  }

  /** Every branch with its working link, if it has one. The link itself is not kept. */
  async displays(tx: TenantTx) {
    const branches = await tx.branch.findMany({
      where: { isActive: true },
      select: {
        id: true,
        nameAr: true,
        clinicCallDisplays: { where: { revokedAt: null }, select: { createdAt: true } },
      },
      orderBy: { code: 'asc' },
    });
    return branches.map((b) => ({
      branchId: b.id,
      branch: b.nameAr,
      createdAt: b.clinicCallDisplays[0]?.createdAt.toISOString() ?? null,
    }));
  }

  private async revokeActive(tx: TenantTx, ctx: Ctx, branchId: string): Promise<boolean> {
    const { count } = await tx.clinicCallDisplay.updateMany({
      where: { branchId, revokedAt: null },
      data: { revokedAt: new Date(), revokedBy: ctx.userId },
    });
    return count > 0;
  }

  /** A new link for the branch; the one before stops working. Shown this once. */
  async createDisplay(tx: TenantTx, ctx: Ctx, branchId: string) {
    await expectBranch(tx, branchId);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`call_display:${branchId}`}, 0))`;
    await this.revokeActive(tx, ctx, branchId);
    const token = randomBytes(32).toString('base64url');
    const row = await tx.clinicCallDisplay.create({
      data: {
        tenantId: ctx.tenantId,
        branchId,
        tokenHash: hashToken(token),
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'display.create', 'clinic_call_display', row.id);
    return { token };
  }

  async revokeDisplay(tx: TenantTx, ctx: Ctx, branchId: string): Promise<void> {
    if (!(await this.revokeActive(tx, ctx, branchId))) {
      throw new NotFoundException({ code: 'DISPLAY_NOT_FOUND' });
    }
    await audit(tx, ctx, 'display.revoke', 'branch', branchId);
  }

  /**
   * What the screen in the waiting room shows. Ticket numbers, doctors and rooms only:
   * nothing that names or describes a patient is ever read into it.
   */
  async screen(tx: TenantTx, tenantId: string, branchId: string) {
    const today = toDate(await companyDay(tx, tenantId));
    const calls = await tx.clinicCall.findMany({
      where: {
        branchId,
        date: today,
        booking: { status: { in: ['arrived', 'in_room', 'done'] } },
      },
      select: {
        id: true,
        bookingId: true,
        ticketNo: true,
        room: true,
        calledAt: true,
        provider: { select: { name: true } },
      },
      orderBy: [{ calledAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    // A patient called twice is listed once, at the latest call.
    const latest = calls
      .filter((c, i) => calls.findIndex((o) => o.bookingId === c.bookingId) === i)
      .slice(0, SHOWN);
    const waiting = await tx.booking.groupBy({
      by: ['providerId'],
      where: {
        branchId,
        date: today,
        status: 'arrived',
        patientId: { not: null },
        emergency: { is: null },
      },
      _count: { _all: true },
    });
    const doctors = await tx.bookingProvider.findMany({
      where: { id: { in: waiting.map((w) => w.providerId) } },
      select: { id: true, name: true, doctor: { select: { roomLabel: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return {
      calls: latest.map((c) => ({
        id: c.id,
        ticket: c.ticketNo,
        doctor: c.provider.name,
        room: c.room,
      })),
      waiting: doctors.map((d) => ({
        doctor: d.name,
        room: d.doctor?.roomLabel ?? null,
        count: waiting.find((w) => w.providerId === d.id)!._count._all,
      })),
    };
  }
}
