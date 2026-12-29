import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { loginName } from '../auth/staff.js';
import { liveInvoices } from '../projects/billed.js';
import { audit, companyDay, type Ctx } from './common.js';
import { priceUnder, rulesOf, stayLines, type BillLine } from './contracts.service.js';
import { byPosition } from './diagnoses.service.js';

/** The visit or the stay a request is about. */
export type ApprovalSource = { appointmentId: string } | { admissionId: string };
export type LineRef = { kind: 'visit' | 'room' } | { orderId: string } | { operationId: string };
export type Decision = 'approved' | 'rejected';

export interface ReplyInput {
  approvalNo?: string | null;
  lines: { id: string; decision: Decision }[];
  approvedAmount?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  note?: string | null;
}

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

const keyOf = (ref: LineRef) =>
  'orderId' in ref
    ? `order:${ref.orderId}`
    : 'operationId' in ref
      ? `operation:${ref.operationId}`
      : ref.kind;

const refOf = (key: string): { orderId?: string; operationId?: string; kind?: string } => {
  const [kind, id] = key.split(':');
  return kind === 'order' ? { orderId: id } : kind === 'operation' ? { operationId: id } : { kind };
};

/**
 * Prior approvals: asked of an insurer on paper, the answer typed in by hand. What is medical in
 * them (the justification, the diagnoses and the names of the lines) is for who reads records.
 */
@Injectable()
export class ApprovalsService {
  /** Whose request it is, what may be put on it, and the words it starts from. */
  private async source(tx: TenantTx, ctx: Ctx, from: ApprovalSource) {
    let patientId: string;
    let lines: (BillLine & { name: string })[];
    let note = '';
    let on: Date;
    if ('appointmentId' in from) {
      const b = await tx.booking.findUnique({
        where: { id: from.appointmentId },
        select: {
          patientId: true,
          providerId: true,
          status: true,
          date: true,
          provider: { select: { name: true } },
          emergency: { select: { fee: true } },
          visit: { include: { diagnoses: byPosition } },
          orders: {
            where: { status: { not: 'cancelled' } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, testId: true, kind: true, name: true, price: true },
          },
        },
      });
      if (!b?.patientId) throw new NotFoundException({ code: 'APPOINTMENT_NOT_FOUND' });
      if (b.status === 'cancelled' || b.status === 'no_show') {
        throw new ConflictException({ code: 'APPOINTMENT_CLOSED' });
      }
      const doctor = await tx.clinicDoctor.findFirst({
        where: { providerId: b.providerId },
        select: { fee: true },
      });
      patientId = b.patientId;
      on = b.date;
      // The list of diagnoses is printed by itself; an older free text would be lost.
      if (!b.visit?.diagnoses.length) note = b.visit?.diagnosis?.trim() ?? '';
      lines = [
        {
          key: 'visit',
          kind: 'visit',
          target: `provider:${b.providerId}`,
          name: `كشف: ${b.provider.name}`,
          other: b.emergency !== null,
          list: (b.emergency?.fee ?? doctor?.fee)?.toFixed() ?? '0',
        },
        ...b.orders.map((o) => ({
          key: `order:${o.id}`,
          kind: o.kind,
          target: `test:${o.testId}`,
          name: o.name,
          list: o.price.toFixed(),
        })),
      ];
    } else {
      const a = await tx.clinicAdmission.findUnique({
        where: { id: from.admissionId },
        select: {
          patientId: true,
          status: true,
          admittedDay: true,
          dischargedDay: true,
        },
      });
      if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
      if (a.status === 'cancelled') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
      const today = toDate(await companyDay(tx, ctx.tenantId));
      patientId = a.patientId;
      on = a.admittedDay;
      // An operation is approved before it is done: those still planned are listed too.
      lines = await stayLines(tx, from.admissionId, a.dischargedDay ?? today, [
        'scheduled',
        'in_progress',
        'done',
      ]);
    }
    const p = await tx.clinicPatient.findUniqueOrThrow({
      where: { id: patientId },
      include: { insurer: true },
    });
    if (!p.insurer?.isActive) throw new ConflictException({ code: 'NO_POLICY' });
    if (p.policyExpiry && p.policyExpiry < on) {
      throw new ConflictException({ code: 'POLICY_EXPIRED' });
    }
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const rules = await rulesOf(tx, p.insurer.id);
    return {
      patient: p,
      insurer: p.insurer,
      note,
      lines: lines
        .filter((l) => l.kind !== 'supply')
        .map((l) => ({ ...priceUnder(rules, l, baseCurrency), key: l.key, name: l.name })),
    };
  }

  /** What the request screen starts from: the lines that need approval already chosen. */
  async draft(tx: TenantTx, ctx: Ctx, from: ApprovalSource) {
    const s = await this.source(tx, ctx, from);
    await audit(
      tx,
      ctx,
      'approval.draft',
      'appointmentId' in from ? 'booking' : 'clinic_admission',
      'appointmentId' in from ? from.appointmentId : from.admissionId,
    );
    return {
      insurer: s.insurer.name,
      note: s.note,
      lines: s.lines.map((l) => ({
        ...refOf(l.key),
        name: l.name,
        listPrice: l.list,
        price: l.price,
        covered: l.covered,
        needsApproval: l.needsApproval,
      })),
    };
  }

  async create(
    tx: TenantTx,
    ctx: Ctx,
    from: ApprovalSource,
    input: { lines: LineRef[]; note?: string },
  ) {
    const s = await this.source(tx, ctx, from);
    const chosen = new Set(input.lines.map(keyOf));
    const lines = s.lines.filter((l) => chosen.has(l.key) && l.covered);
    if (lines.length !== chosen.size) {
      throw new BadRequestException({ code: 'APPROVAL_LINES_CHANGED' });
    }
    // Numbers are taken one at a time and nothing is deleted, so none is skipped.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_approvals:${ctx.tenantId}`}, 0))`;
    const last = await tx.clinicApproval.aggregate({ _max: { number: true } });
    const number = (last._max.number ?? 0) + 1;
    const row = await tx.clinicApproval.create({
      data: {
        tenantId: ctx.tenantId,
        number,
        patientId: s.patient.id,
        insurerId: s.insurer.id,
        memberNo: s.patient.memberNo,
        ...('appointmentId' in from
          ? { bookingId: from.appointmentId }
          : { admissionId: from.admissionId }),
        requestNote: input.note ?? null,
        requestedBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.clinicApprovalLine.createMany({
      data: lines.map((l, position) => ({
        ...refOf(l.key),
        tenantId: ctx.tenantId,
        approvalId: row.id,
        position,
        name: l.name,
        listPrice: l.list,
        contractPrice: l.price,
      })),
    });
    await audit(tx, ctx, 'approval.create', 'clinic_approval', row.id);
    return { id: row.id, number };
  }

  /** Of these approvals, those a counting claim was billed under. */
  private async used(tx: TenantTx, ids: string[]): Promise<Set<string>> {
    const rows = await tx.clinicApprovalUse.findMany({ where: { approvalId: { in: ids } } });
    const live = await liveInvoices(
      tx,
      rows.map((r) => r.invoiceId),
    );
    return new Set(rows.filter((r) => live.has(r.invoiceId)).map((r) => r.approvalId));
  }

  /** Waiting ones first, the longest waiting at the top; the rest newest first. */
  async list(
    tx: TenantTx,
    ctx: Ctx,
    q: {
      status?: string;
      insurerId?: string;
      from?: string;
      to?: string;
      appointmentId?: string;
      admissionId?: string;
    },
  ) {
    const rows = await tx.clinicApproval.findMany({
      where: {
        status: q.status,
        insurerId: q.insurerId,
        bookingId: q.appointmentId,
        admissionId: q.admissionId,
        requestedAt: {
          gte: q.from ? toDate(q.from) : undefined,
          // A day either side of midnight UTC is near enough for a filter.
          lt: q.to ? new Date(toDate(q.to).getTime() + 86_400_000) : undefined,
        },
      },
      include: {
        patient: { select: { fileNo: true, name: true } },
        insurer: { select: { name: true } },
        lines: { select: { decision: true } },
      },
      orderBy: [{ number: 'desc' }],
      take: 500,
    });
    const used = await this.used(
      tx,
      rows.map((r) => r.id),
    );
    const today = await companyDay(tx, ctx.tenantId);
    const soon = day(new Date(toDate(today).getTime() + 3 * 86_400_000))!;
    // Patient names leave the screen with this list: who read it is kept.
    await audit(tx, ctx, 'approval.list', 'tenant', ctx.tenantId);
    const views = rows.map((r) => {
      const open = r.status === 'approved' || r.status === 'partial';
      const validTo = day(r.validTo);
      return {
        id: r.id,
        number: r.number,
        status: r.status,
        patient: r.patient.name,
        fileNo: r.patient.fileNo,
        insurer: r.insurer.name,
        memberNo: r.memberNo,
        approvalNo: r.approvalNo,
        approvedAmount: r.approvedAmount?.toFixed() ?? null,
        validTo,
        appointmentId: r.bookingId,
        admissionId: r.admissionId,
        requestedAt: r.requestedAt.toISOString(),
        sentAt: r.sentAt?.toISOString() ?? null,
        waitingHours:
          r.status === 'requested'
            ? Math.floor((Date.now() - r.requestedAt.getTime()) / 3_600_000)
            : null,
        expired: open && validTo !== null && validTo < today,
        expiring:
          open && !used.has(r.id) && validTo !== null && validTo >= today && validTo <= soon,
        lines: r.lines.length,
        approvedLines: r.lines.filter((l) => l.decision === 'approved').length,
        used: used.has(r.id),
      };
    });
    return [
      ...views.filter((v) => v.status === 'requested').reverse(),
      ...views.filter((v) => v.status !== 'requested'),
    ];
  }

  async get(tx: TenantTx, ctx: Ctx, id: string, medical: boolean) {
    const r = await tx.clinicApproval.findUnique({
      where: { id },
      include: {
        patient: { select: { fileNo: true, name: true, birthDate: true, gender: true } },
        insurer: { select: { name: true, contractNo: true } },
        lines: { orderBy: { position: 'asc' } },
        booking: {
          select: {
            date: true,
            provider: { select: { name: true } },
            visit: { include: { diagnoses: byPosition } },
          },
        },
        admission: {
          select: {
            admittedDay: true,
            provider: { select: { name: true } },
            diagnoses: byPosition,
          },
        },
      },
    });
    if (!r) throw new NotFoundException({ code: 'APPROVAL_NOT_FOUND' });
    const at = r.booking ?? r.admission!;
    const person = await tx.user.findUnique({
      where: { id: r.requestedBy },
      select: { email: true },
    });
    await audit(tx, ctx, 'approval.view', 'clinic_approval', id);
    return {
      id: r.id,
      number: r.number,
      status: r.status,
      patient: r.patient.name,
      fileNo: r.patient.fileNo,
      birthDate: day(r.patient.birthDate),
      gender: r.patient.gender,
      insurer: r.insurer.name,
      contractNo: r.insurer.contractNo,
      memberNo: r.memberNo,
      approvalNo: r.approvalNo,
      approvedAmount: r.approvedAmount?.toFixed() ?? null,
      validFrom: day(r.validFrom),
      validTo: day(r.validTo),
      requestedAt: r.requestedAt.toISOString(),
      repliedAt: r.repliedAt?.toISOString() ?? null,
      sentAt: r.sentAt?.toISOString() ?? null,
      requestedBy: person ? loginName(person.email) : null,
      serviceDay: day(r.booking?.date ?? r.admission!.admittedDay),
      stay: r.admissionId !== null,
      used: (await this.used(tx, [id])).has(id),
      lines: r.lines.map((l) => ({
        id: l.id,
        name: medical ? l.name : null,
        listPrice: l.listPrice.toFixed(),
        price: l.contractPrice.toFixed(),
        decision: l.decision,
      })),
      medical: medical
        ? {
            doctor: at.provider.name,
            note: r.requestNote,
            replyNote: r.replyNote,
            cancelReason: r.cancelReason,
            diagnoses: (r.booking
              ? (r.booking.visit?.diagnoses ?? [])
              : r.admission!.diagnoses
            ).map((d) => ({ code: d.code, name: d.name })),
          }
        : null,
    };
  }

  /**
   * The row, with its visit or stay locked: a collection in progress is waited for, so that what
   * it billed under this approval is seen.
   */
  private async open(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id =
      (SELECT booking_id FROM clinic_approvals WHERE id = ${id}::uuid) FOR UPDATE`;
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id =
      (SELECT admission_id FROM clinic_approvals WHERE id = ${id}::uuid) FOR UPDATE`;
    const r = await tx.clinicApproval.findUnique({
      where: { id },
      include: { lines: { select: { id: true } } },
    });
    if (!r) throw new NotFoundException({ code: 'APPROVAL_NOT_FOUND' });
    if (r.status === 'cancelled') throw new ConflictException({ code: 'APPROVAL_CANCELLED' });
    return r;
  }

  private async expectUnused(tx: TenantTx, id: string): Promise<void> {
    if ((await this.used(tx, [id])).has(id)) {
      throw new ConflictException({ code: 'APPROVAL_IN_USE' });
    }
  }

  /** The insurer's answer; a mistake is answered again while nothing was billed under it. */
  async reply(tx: TenantTx, ctx: Ctx, id: string, input: ReplyInput): Promise<void> {
    const r = await this.open(tx, id);
    await this.expectUnused(tx, id);
    const said = new Map(input.lines.map((l) => [l.id, l.decision]));
    if (said.size !== r.lines.length || !r.lines.every((l) => said.has(l.id))) {
      throw new BadRequestException({ code: 'APPROVAL_LINES_CHANGED' });
    }
    const yes = input.lines.filter((l) => l.decision === 'approved').length;
    const status = yes === r.lines.length ? 'approved' : yes ? 'partial' : 'rejected';
    if (yes && !input.approvalNo) throw new BadRequestException({ code: 'APPROVAL_NO_REQUIRED' });
    if (input.validFrom && input.validTo && input.validFrom > input.validTo) {
      throw new BadRequestException({ code: 'DATE_RANGE' });
    }
    if (input.approvedAmount && compare(input.approvedAmount, '0') <= 0) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    for (const decision of ['approved', 'rejected'] as const) {
      await tx.clinicApprovalLine.updateMany({
        where: {
          approvalId: id,
          id: { in: [...said].filter(([, d]) => d === decision).map(([k]) => k) },
        },
        data: { decision },
      });
    }
    await tx.clinicApproval.update({
      where: { id },
      data: {
        status,
        approvalNo: input.approvalNo ?? null,
        approvedAmount: input.approvedAmount ?? null,
        validFrom: input.validFrom ? toDate(input.validFrom) : null,
        validTo: input.validTo ? toDate(input.validTo) : null,
        // Left out, a note stays: who records replies may not be the one who reads it.
        replyNote: input.note,
        repliedBy: ctx.userId,
        repliedAt: new Date(),
      },
    });
    await audit(tx, ctx, 'approval.reply', 'clinic_approval', id, { status });
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await this.open(tx, id);
    await this.expectUnused(tx, id);
    await tx.clinicApproval.update({
      where: { id },
      data: { status: 'cancelled', cancelReason: reason },
    });
    await audit(tx, ctx, 'approval.cancel', 'clinic_approval', id);
  }

  /** Noted by hand: nothing is sent from here. */
  async sent(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.open(tx, id);
    await tx.clinicApproval.updateMany({
      where: { id, sentAt: null },
      data: { sentAt: new Date() },
    });
    await audit(tx, ctx, 'approval.sent', 'clinic_approval', id);
  }
}
