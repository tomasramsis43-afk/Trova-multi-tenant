import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { fmt } from '../accounting/dates.js';
import { AppointmentsService } from './appointments.service.js';
import { audit, companyDay, type Ctx } from './common.js';
import { byPosition } from './diagnoses.service.js';
import { names } from './stay.service.js';
import { ageYears } from './watch.js';

export type Source = { appointmentId: string } | { admissionId: string };

export interface ReferralInput {
  appointmentId?: string;
  admissionId?: string;
  providerId?: string;
  departmentId?: string;
  facility?: string;
  kind: 'consultation' | 'transfer';
  urgency: 'routine' | 'urgent' | 'emergency';
  reason: string;
  summary?: string | null;
}

export interface AcceptInput {
  booking?: { date: string; startMinute: number | null; outsideHours?: boolean };
}

interface Me {
  providerId: string;
  departmentId: string;
}

const include = {
  patient: { select: { id: true, name: true, fileNo: true, birthDate: true, gender: true } },
  fromProvider: { select: { name: true, userId: true } },
  toProvider: { select: { name: true } },
  toDepartment: { select: { name: true } },
  acceptedProvider: { select: { name: true } },
  addenda: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.ClinicReferralInclude;
type Row = Prisma.ClinicReferralGetPayload<{ include: typeof include }>;

const URGENCY = { emergency: 0, urgent: 1, routine: 2 } as const;

/** The doctor the signed-in user is, if any. */
async function doctorOf(tx: TenantTx, ctx: Ctx): Promise<Me | null> {
  return tx.clinicDoctor.findFirst({
    where: { provider: { userId: ctx.userId, isActive: true } },
    select: { providerId: true, departmentId: true },
  });
}

const addressed = (r: Row, me: Me): boolean =>
  r.fromProviderId !== me.providerId &&
  (r.toProviderId === me.providerId || r.toDepartmentId === me.departmentId);

const sentBy = (r: Row, ctx: Ctx): boolean =>
  r.createdBy === ctx.userId || r.fromProvider.userId === ctx.userId;

/** What this user may do with it now. */
function can(r: Row, ctx: Ctx, me: Me | null) {
  const internal = r.outsideFacility === null;
  const receiver = internal && me !== null && addressed(r, me);
  const took = me !== null && r.acceptedProviderId === me.providerId;
  return {
    accept: receiver && r.status === 'sent',
    answer:
      (r.status === 'accepted' && took) ||
      (receiver && r.status === 'sent' && r.kind === 'consultation'),
    cancel:
      sentBy(r, ctx) &&
      (r.status === 'sent' || (r.status === 'accepted' && r.kind === 'consultation')),
    addend: r.status === 'answered' && took,
  };
}

/**
 * Referrals and consultations between doctors. What was asked and answered is never edited;
 * a correction is an addendum. A transfer of care of a stay changes its doctor from then on.
 */
@Injectable()
export class ReferralsService {
  constructor(private readonly appointments: AppointmentsService) {}

  /** The file behind a referral: whose it is, its doctor and what the file says. */
  private async source(tx: TenantTx, from: Source) {
    if ('appointmentId' in from) {
      const b = await tx.booking.findUnique({
        where: { id: from.appointmentId },
        include: {
          patient: true,
          visit: {
            include: {
              diagnoses: byPosition,
              lines: { where: { removedAt: null }, orderBy: { lineNo: 'asc' } },
            },
          },
        },
      });
      if (!b?.patient) throw new NotFoundException({ code: 'APPOINTMENT_NOT_FOUND' });
      if (b.status === 'cancelled' || b.status === 'no_show') {
        throw new ConflictException({ code: 'BOOKING_STATUS', status: b.status });
      }
      return {
        at: { bookingId: b.id },
        patient: b.patient,
        providerId: b.providerId,
        diagnoses: b.visit?.diagnoses.map((d) => d.name) ?? [],
        medicines:
          b.visit?.lines.map((l) => [l.drug, l.dose, l.frequency].filter(Boolean).join(' ')) ?? [],
      };
    }
    const a = await tx.clinicAdmission.findUnique({
      where: { id: from.admissionId },
      include: {
        patient: true,
        diagnoses: byPosition,
        medOrders: { where: { stoppedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status !== 'admitted') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    const now = new Date();
    return {
      at: { admissionId: a.id },
      patient: a.patient,
      providerId: a.providerId,
      diagnoses: a.diagnoses.map((d) => d.name),
      medicines: a.medOrders
        .filter((o) => !o.endAt || o.endAt > now)
        .map((o) => `${o.drug} ${o.dose}`),
    };
  }

  /** The clinical summary a new referral starts from. */
  async draft(tx: TenantTx, ctx: Ctx, from: Source) {
    const s = await this.source(tx, from);
    const lines = [
      ['التشخيص', [...new Set(s.diagnoses)].join('، ')],
      ['الحساسية', s.patient.allergies],
      ['أمراض مزمنة', s.patient.chronic],
      ['الأدوية الحالية', s.medicines.join('، ')],
    ];
    const [entity, id] =
      'appointmentId' in from
        ? ['booking', from.appointmentId]
        : ['clinic_admission', from.admissionId];
    await audit(tx, ctx, 'referral.draft', entity!, id!);
    return {
      summary: lines
        .filter(([, v]) => v)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n'),
      providerId: s.providerId,
    };
  }

  async send(tx: TenantTx, ctx: Ctx, input: ReferralInput): Promise<{ id: string }> {
    const from: Source = input.appointmentId
      ? { appointmentId: input.appointmentId }
      : { admissionId: input.admissionId! };
    const s = await this.source(tx, from);
    const me = await doctorOf(tx, ctx);
    const fromProviderId = me?.providerId ?? s.providerId;
    // Only the doctor responsible for the stay hands it to another.
    if (input.kind === 'transfer' && input.admissionId && fromProviderId !== s.providerId) {
      throw new ForbiddenException({ code: 'REFERRAL_NOT_ATTENDING' });
    }
    if (input.providerId) {
      if (input.providerId === fromProviderId) {
        throw new ConflictException({ code: 'REFERRAL_SELF' });
      }
      const ok = await tx.clinicDoctor.count({
        where: { providerId: input.providerId, provider: { isActive: true } },
      });
      if (!ok) throw new BadRequestException({ code: 'PROVIDER_NOT_FOUND' });
    }
    if (
      input.departmentId &&
      !(await tx.clinicDepartment.count({ where: { id: input.departmentId, isActive: true } }))
    ) {
      throw new BadRequestException({ code: 'DEPARTMENT_NOT_FOUND' });
    }
    const row = await tx.clinicReferral.create({
      data: {
        ...s.at,
        tenantId: ctx.tenantId,
        patientId: s.patient.id,
        fromProviderId,
        toProviderId: input.providerId ?? null,
        toDepartmentId: input.departmentId ?? null,
        outsideFacility: input.facility ?? null,
        kind: input.kind,
        urgency: input.urgency,
        reason: input.reason,
        summary: input.summary ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'referral.send', 'clinic_referral', row.id);
    return row;
  }

  private async views(tx: TenantTx, ctx: Ctx, rows: Row[]) {
    const me = await doctorOf(tx, ctx);
    const today = await companyDay(tx, ctx.tenantId);
    const name = await names(
      tx,
      rows.flatMap((r) => [
        r.createdBy,
        r.answeredBy,
        r.declinedBy,
        r.cancelledBy,
        ...r.addenda.map((a) => a.createdBy),
      ]),
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      urgency: r.urgency,
      status: r.status,
      appointmentId: r.bookingId,
      admissionId: r.admissionId,
      patient: {
        id: r.patient.id,
        name: r.patient.name,
        fileNo: r.patient.fileNo,
        age: ageYears(r.patient.birthDate, today),
        gender: r.patient.gender,
      },
      from: r.fromProvider.name,
      to: r.toProvider?.name ?? r.toDepartment?.name ?? r.outsideFacility!,
      department: r.toDepartmentId !== null,
      outside: r.outsideFacility !== null,
      reason: r.reason,
      summary: r.summary,
      sentAt: r.createdAt.toISOString(),
      day: fmt(r.createdAt),
      waitingMinutes:
        r.status === 'sent' ? Math.floor((Date.now() - r.createdAt.getTime()) / 60_000) : null,
      acceptedBy: r.acceptedProvider?.name ?? null,
      acceptedAt: r.acceptedAt?.toISOString() ?? null,
      newAppointmentId: r.newBookingId,
      declineReason: r.declineReason,
      cancelReason: r.cancelReason,
      opinion: r.opinion,
      recommendations: r.recommendations,
      answeredAt: r.answeredAt?.toISOString() ?? null,
      answeredBy: name(r.answeredBy),
      /** The sender has not opened the latest answer. */
      unseen:
        sentBy(r, ctx) && (r.status === 'answered' || r.status === 'declined') && r.seenAt === null,
      addenda: r.addenda.map((a) => ({
        text: a.text,
        at: a.createdAt.toISOString(),
        by: name(a.createdBy),
      })),
      can: can(r, ctx, me),
    }));
  }

  /** Those of one visit or stay, newest first. */
  async list(tx: TenantTx, ctx: Ctx, from: Source) {
    const rows = await tx.clinicReferral.findMany({
      where:
        'appointmentId' in from
          ? { OR: [{ bookingId: from.appointmentId }, { newBookingId: from.appointmentId }] }
          : { admissionId: from.admissionId },
      include,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const [entity, id] =
      'appointmentId' in from
        ? ['booking', from.appointmentId]
        : ['clinic_admission', from.admissionId];
    await audit(tx, ctx, 'referral.list', entity!, id!);
    return this.views(tx, ctx, rows);
  }

  /** What waits for this doctor, urgent first, and the answers the user has not opened. */
  async inbox(tx: TenantTx, ctx: Ctx) {
    const me = await doctorOf(tx, ctx);
    const incoming = me
      ? await tx.clinicReferral.findMany({
          where: {
            fromProviderId: { not: me.providerId },
            OR: [
              {
                status: 'sent',
                OR: [{ toProviderId: me.providerId }, { toDepartmentId: me.departmentId }],
              },
              { status: 'accepted', acceptedProviderId: me.providerId },
            ],
          },
          include,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        })
      : [];
    incoming.sort((a, b) => URGENCY[a.urgency] - URGENCY[b.urgency]);
    const answers = await tx.clinicReferral.findMany({
      where: {
        status: { in: ['answered', 'declined'] },
        seenAt: null,
        OR: [{ createdBy: ctx.userId }, { fromProvider: { userId: ctx.userId } }],
      },
      include,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    if (incoming.length || answers.length) {
      await audit(tx, ctx, 'referral.inbox', 'clinic_referral', ctx.userId);
    }
    return {
      doctor: me !== null,
      unread: incoming.filter((r) => r.status === 'sent').length,
      incoming: await this.views(tx, ctx, incoming),
      answers: await this.views(tx, ctx, answers),
    };
  }

  /** One referral; the sender opening an answer marks it seen. */
  async get(tx: TenantTx, ctx: Ctx, id: string) {
    const r = await tx.clinicReferral.findUnique({ where: { id }, include });
    if (!r) throw new NotFoundException({ code: 'REFERRAL_NOT_FOUND' });
    await audit(tx, ctx, 'referral.view', 'clinic_referral', id);
    if (sentBy(r, ctx) && (r.status === 'answered' || r.status === 'declined') && !r.seenAt) {
      await tx.clinicReferral.update({ where: { id }, data: { seenAt: new Date() } });
    }
    return (await this.views(tx, ctx, [r]))[0]!;
  }

  private async find(tx: TenantTx, id: string): Promise<Row> {
    const r = await tx.clinicReferral.findUnique({ where: { id }, include });
    if (!r) throw new NotFoundException({ code: 'REFERRAL_NOT_FOUND' });
    return r;
  }

  /** Locked: the stay first (as a discharge locks it), then the referral. */
  private async locked(tx: TenantTx, id: string): Promise<Row> {
    const found = await this.find(tx, id);
    if (found.admissionId) {
      await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${found.admissionId}::uuid FOR UPDATE`;
    }
    await tx.$executeRaw`SELECT 1 FROM clinic_referrals WHERE id = ${id}::uuid FOR UPDATE`;
    return this.find(tx, id);
  }

  /** The signed-in doctor, when this referral is theirs or their department's to take. */
  private async receiver(tx: TenantTx, ctx: Ctx, r: Row): Promise<Me> {
    const me = await doctorOf(tx, ctx);
    if (!me) throw new ForbiddenException({ code: 'NOT_A_DOCTOR' });
    const theirs = r.acceptedProviderId ? r.acceptedProviderId === me.providerId : addressed(r, me);
    if (!theirs) {
      // Someone of the department came second.
      if (r.acceptedProviderId && addressed(r, me)) {
        throw new ConflictException({ code: 'REFERRAL_TAKEN' });
      }
      throw new ForbiddenException({ code: 'REFERRAL_NOT_YOURS' });
    }
    return me;
  }

  private expect(r: Row, ...statuses: Row['status'][]): void {
    if (!statuses.includes(r.status)) {
      throw new ConflictException({
        code: r.status === 'accepted' ? 'REFERRAL_TAKEN' : 'REFERRAL_CLOSED',
      });
    }
  }

  /** The stay's doctor from now on, with who was responsible until when. */
  private async takeOver(tx: TenantTx, ctx: Ctx, r: Row, providerId: string): Promise<void> {
    const a = await tx.clinicAdmission.findUniqueOrThrow({ where: { id: r.admissionId! } });
    if (a.status !== 'admitted') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    if (a.providerId === providerId) return;
    // The stay changed hands after this was sent: the old request no longer speaks for it.
    if (a.providerId !== r.fromProviderId) {
      throw new ConflictException({ code: 'REFERRAL_DOCTOR_CHANGED' });
    }
    const row = { tenantId: ctx.tenantId, admissionId: a.id };
    if (!(await tx.clinicStayDoctor.count({ where: { admissionId: a.id } }))) {
      await tx.clinicStayDoctor.create({
        data: { ...row, providerId: a.providerId, fromAt: a.createdAt, createdBy: a.createdBy },
      });
    }
    await tx.clinicStayDoctor.create({
      data: { ...row, providerId, fromAt: new Date(), referralId: r.id, createdBy: ctx.userId },
    });
    await tx.clinicAdmission.update({ where: { id: a.id }, data: { providerId } });
    await audit(tx, ctx, 'admission.doctor', 'clinic_admission', a.id, { referralId: r.id });
  }

  async accept(tx: TenantTx, ctx: Ctx, id: string, input: AcceptInput) {
    const r = await this.locked(tx, id);
    const me = await this.receiver(tx, ctx, r);
    this.expect(r, 'sent');
    let newBookingId: string | null = null;
    if (input.booking) {
      // A stay is seen on the ward: nothing to book.
      if (r.admissionId) throw new ConflictException({ code: 'REFERRAL_NO_BOOKING' });
      const made = await this.appointments.create(tx, ctx, {
        ...input.booking,
        providerId: me.providerId,
        patientId: r.patientId,
      });
      newBookingId = made.id;
    }
    if (r.admissionId && r.kind === 'transfer') await this.takeOver(tx, ctx, r, me.providerId);
    await tx.clinicReferral.update({
      where: { id },
      data: {
        status: 'accepted',
        acceptedProviderId: me.providerId,
        acceptedBy: ctx.userId,
        acceptedAt: new Date(),
        newBookingId,
      },
    });
    await audit(tx, ctx, 'referral.accept', 'clinic_referral', id);
    return { appointmentId: newBookingId };
  }

  async decline(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const r = await this.locked(tx, id);
    await this.receiver(tx, ctx, r);
    this.expect(r, 'sent');
    await tx.clinicReferral.update({
      where: { id },
      data: {
        status: 'declined',
        declinedBy: ctx.userId,
        declinedAt: new Date(),
        declineReason: reason,
      },
    });
    await audit(tx, ctx, 'referral.decline', 'clinic_referral', id);
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const r = await this.locked(tx, id);
    if (!sentBy(r, ctx)) throw new ForbiddenException({ code: 'REFERRAL_NOT_YOURS' });
    if (!can(r, ctx, null).cancel) throw new ConflictException({ code: 'REFERRAL_CLOSED' });
    await tx.clinicReferral.update({
      where: { id },
      data: {
        status: 'cancelled',
        cancelledBy: ctx.userId,
        cancelledAt: new Date(),
        cancelReason: reason,
      },
    });
    await audit(tx, ctx, 'referral.cancel', 'clinic_referral', id);
  }

  async answer(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { opinion: string; recommendations?: string | null },
  ): Promise<void> {
    const r = await this.locked(tx, id);
    const me = await this.receiver(tx, ctx, r);
    // A consultation may be answered on the spot; a transfer is accepted first.
    this.expect(r, 'accepted', ...(r.kind === 'consultation' ? (['sent'] as const) : []));
    const now = new Date();
    await tx.clinicReferral.update({
      where: { id },
      data: {
        ...(r.status === 'sent'
          ? { acceptedProviderId: me.providerId, acceptedBy: ctx.userId, acceptedAt: now }
          : {}),
        status: 'answered',
        opinion: input.opinion,
        recommendations: input.recommendations ?? null,
        answeredBy: ctx.userId,
        answeredAt: now,
      },
    });
    await audit(tx, ctx, 'referral.answer', 'clinic_referral', id);
  }

  async addendum(tx: TenantTx, ctx: Ctx, id: string, text: string): Promise<void> {
    const r = await this.locked(tx, id);
    await this.receiver(tx, ctx, r);
    if (r.status !== 'answered') throw new ConflictException({ code: 'REFERRAL_NOT_ANSWERED' });
    await tx.clinicReferralAddendum.create({
      data: { tenantId: ctx.tenantId, referralId: id, text, createdBy: ctx.userId },
    });
    // The sender has something new to read.
    await tx.clinicReferral.update({ where: { id }, data: { seenAt: null } });
    await audit(tx, ctx, 'referral.addendum', 'clinic_referral', id);
  }
}
