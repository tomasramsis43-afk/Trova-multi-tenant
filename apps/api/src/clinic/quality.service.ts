import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { fmt, toDate } from '../accounting/dates.js';
import { loginName } from '../auth/staff.js';
import { audit, companyNow, type Ctx } from './common.js';
import { names } from './stay.service.js';

export interface IncidentInput {
  branchId: string;
  date: string;
  minute: number;
  place: string;
  type: Prisma.ClinicIncidentUncheckedCreateInput['type'];
  severity: Prisma.ClinicIncidentUncheckedCreateInput['severity'];
  patientId?: string | null;
  description: string;
  immediateAction?: string | null;
  hideReporter?: boolean;
}

/** Who is asking: quality sees everything, the rest only what is theirs. */
export interface Viewer {
  quality: boolean;
  patients: boolean;
}

type Written = { id: string; reportedBy: string; hideReporter: boolean };

export const incidentNo = (n: number) => `IR-${String(n).padStart(5, '0')}`;

/**
 * Incident (occurrence variance) reports. Nothing is deleted and each step adds an event. The
 * audit log carries no actor for a report whose writer asked to stay unnamed.
 */
@Injectable()
export class QualityService {
  /** Branches, and patients are searched through their own screen's rights. */
  async options(tx: TenantTx, ctx: Ctx) {
    const branches = await tx.branch.findMany({
      where: { isActive: true },
      select: { id: true, nameAr: true },
      orderBy: { createdAt: 'asc' },
    });
    return { branches, now: await companyNow(tx, ctx.tenantId) };
  }

  /** Who a review or a corrective action can be given to. */
  async members(tx: TenantTx) {
    const rows = await tx.membership.findMany({
      where: { status: 'active', expiresAt: null },
      select: { userId: true, user: { select: { email: true } } },
    });
    return rows.map((r) => ({ userId: r.userId, login: loginName(r.user.email) }));
  }

  /** The audit row, without an actor when it would name a writer who asked to stay unnamed. */
  private async trail(tx: TenantTx, ctx: Ctx, r: Written, kind: string): Promise<void> {
    if (!r.hideReporter || r.reportedBy !== ctx.userId) {
      return audit(tx, ctx, `incident.${kind}`, 'clinic_incident', r.id);
    }
    await tx.auditLog.create({
      data: {
        tenantId: ctx.tenantId,
        actorType: 'user',
        action: `clinic.incident.${kind}`,
        entity: 'clinic_incident',
        entityId: r.id,
      },
      select: { id: true },
    });
  }

  private async expectMember(tx: TenantTx, userId: string): Promise<void> {
    if (!(await tx.membership.count({ where: { userId, status: 'active', expiresAt: null } }))) {
      throw new BadRequestException({ code: 'MEMBER_NOT_FOUND' });
    }
  }

  async report(tx: TenantTx, ctx: Ctx, input: IncidentInput) {
    if (!(await tx.branch.count({ where: { id: input.branchId } }))) {
      throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    }
    if (input.patientId && !(await tx.clinicPatient.count({ where: { id: input.patientId } }))) {
      throw new BadRequestException({ code: 'PATIENT_NOT_FOUND' });
    }
    const now = await companyNow(tx, ctx.tenantId);
    if (input.date > now.date || (input.date === now.date && input.minute > now.minute)) {
      throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_incidents:${ctx.tenantId}`}, 0))`;
    const number = (await tx.clinicIncident.count()) + 1;
    const row = await tx.clinicIncident.create({
      data: {
        ...input,
        date: toDate(input.date),
        tenantId: ctx.tenantId,
        number,
        reportedBy: ctx.userId,
      },
      select: { id: true },
    });
    const written = { id: row.id, reportedBy: ctx.userId, hideReporter: !!input.hideReporter };
    await this.trail(tx, ctx, written, 'report');
    return { id: row.id, number: incidentNo(number) };
  }

  /** Quality: every report. Anyone else: what they filed and what was given to them to review. */
  async list(
    tx: TenantTx,
    ctx: Ctx,
    viewer: Viewer,
    q: { status?: 'new' | 'under_review' | 'closed' },
  ) {
    const rows = await tx.clinicIncident.findMany({
      where: {
        status: q.status,
        ...(viewer.quality ? {} : { OR: [{ reportedBy: ctx.userId }, { assigneeId: ctx.userId }] }),
      },
      include: { branch: { select: { nameAr: true } } },
      orderBy: { number: 'desc' },
      take: 300,
    });
    const name = await names(
      tx,
      rows.flatMap((r) => [r.assigneeId, viewer.quality || !r.hideReporter ? r.reportedBy : null]),
    );
    return rows.map((r) => ({
      id: r.id,
      number: incidentNo(r.number),
      date: fmt(r.date),
      minute: r.minute,
      branch: r.branch.nameAr,
      place: r.place,
      type: r.type,
      severity: r.severity,
      status: r.status,
      mine: r.reportedBy === ctx.userId,
      assignee: viewer.quality ? name(r.assigneeId) : null,
      reporter: viewer.quality || !r.hideReporter ? name(r.reportedBy) : null,
    }));
  }

  async get(tx: TenantTx, ctx: Ctx, viewer: Viewer, id: string) {
    const r = await tx.clinicIncident.findUnique({
      where: { id },
      include: {
        branch: { select: { nameAr: true } },
        patient: { select: { id: true, name: true, fileNo: true } },
        actions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    const assigned = r?.assigneeId === ctx.userId;
    // Another's report is answered like one that does not exist.
    if (!r || !(viewer.quality || assigned || r.reportedBy === ctx.userId)) {
      throw new NotFoundException({ code: 'INCIDENT_NOT_FOUND' });
    }
    const whole = viewer.quality || assigned;
    const named = viewer.quality || !r.hideReporter;
    const name = await names(tx, [
      named ? r.reportedBy : null,
      r.assigneeId,
      r.closedBy,
      ...r.actions.flatMap((a) => [a.ownerId, a.doneBy]),
      ...r.events.map((e) => e.createdBy),
    ]);
    await this.trail(tx, ctx, r, 'view');
    return {
      id: r.id,
      number: incidentNo(r.number),
      date: fmt(r.date),
      minute: r.minute,
      branch: r.branch.nameAr,
      place: r.place,
      type: r.type,
      severity: r.severity,
      status: r.status,
      description: r.description,
      immediateAction: r.immediateAction,
      patient: r.patient && (viewer.quality || viewer.patients) ? r.patient : null,
      hideReporter: r.hideReporter,
      mine: r.reportedBy === ctx.userId,
      reporter: named ? name(r.reportedBy) : null,
      // The review is quality's work: the writer of a report sees where it stands.
      review: whole
        ? {
            assigneeId: r.assigneeId,
            assignee: name(r.assigneeId),
            rootCause: r.rootCause,
            closedAt: r.closedAt?.toISOString() ?? null,
            closedBy: name(r.closedBy),
            actions: r.actions.map((a) => ({
              id: a.id,
              text: a.text,
              owner: name(a.ownerId),
              dueDate: fmt(a.dueDate),
              doneAt: a.doneAt?.toISOString() ?? null,
              doneBy: name(a.doneBy),
              doneNote: a.doneNote,
              cancelledAt: a.cancelledAt?.toISOString() ?? null,
              cancelReason: a.cancelReason,
            })),
            events: r.events.map((e) => ({
              id: e.id,
              kind: e.kind,
              note: e.note,
              at: e.createdAt.toISOString(),
              by: name(e.createdBy),
            })),
          }
        : null,
    };
  }

  private async locked(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_incidents WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.clinicIncident.findUnique({ where: { id } });
    if (!r) throw new NotFoundException({ code: 'INCIDENT_NOT_FOUND' });
    return r;
  }

  private async open(tx: TenantTx, id: string) {
    const r = await this.locked(tx, id);
    if (r.status === 'closed') throw new ConflictException({ code: 'INCIDENT_CLOSED' });
    return r;
  }

  private async event(tx: TenantTx, ctx: Ctx, r: Written, kind: string, note?: string) {
    await tx.clinicIncidentEvent.create({
      data: {
        tenantId: ctx.tenantId,
        incidentId: r.id,
        kind,
        note: note ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.trail(tx, ctx, r, kind);
  }

  /** Classify, assign and write the root cause. Each change keeps what it replaced. */
  async review(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: {
      type?: IncidentInput['type'];
      severity?: IncidentInput['severity'];
      assigneeId?: string | null;
      rootCause?: string | null;
    },
  ): Promise<void> {
    const r = await this.open(tx, id);
    if (input.assigneeId) await this.expectMember(tx, input.assigneeId);
    await tx.clinicIncident.update({
      where: { id },
      data: { ...input, status: 'under_review' },
    });
    const name = await names(tx, [r.assigneeId, input.assigneeId ?? null]);
    const was: string[] = [];
    if (input.type && input.type !== r.type) was.push(`type: ${r.type} → ${input.type}`);
    if (input.severity && input.severity !== r.severity) {
      was.push(`severity: ${r.severity} → ${input.severity}`);
    }
    if (input.assigneeId !== undefined && input.assigneeId !== r.assigneeId) {
      was.push(`assignee: ${name(r.assigneeId) ?? '-'} → ${name(input.assigneeId) ?? '-'}`);
    }
    if (input.rootCause !== undefined && input.rootCause !== r.rootCause && r.rootCause) {
      was.push(`root cause was: ${r.rootCause}`);
    }
    await this.event(tx, ctx, r, 'review', was.join('\n') || undefined);
  }

  async addAction(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { text: string; ownerId: string; dueDate: string },
  ): Promise<void> {
    const r = await this.open(tx, id);
    await this.expectMember(tx, input.ownerId);
    await tx.clinicIncidentAction.create({
      data: {
        tenantId: ctx.tenantId,
        incidentId: id,
        text: input.text,
        ownerId: input.ownerId,
        dueDate: toDate(input.dueDate),
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.clinicIncident.update({ where: { id }, data: { status: 'under_review' } });
    await this.event(tx, ctx, r, 'action_add', input.text);
  }

  private async pendingAction(tx: TenantTx, actionId: string) {
    const found = await tx.clinicIncidentAction.findUnique({
      where: { id: actionId },
      select: { incidentId: true },
    });
    if (!found) throw new NotFoundException({ code: 'ACTION_NOT_FOUND' });
    const r = await this.locked(tx, found.incidentId);
    const a = await tx.clinicIncidentAction.findUniqueOrThrow({ where: { id: actionId } });
    if (a.doneAt || a.cancelledAt) throw new ConflictException({ code: 'ACTION_FINISHED' });
    return { a, r };
  }

  /** By its owner, or by quality on their behalf. */
  async done(
    tx: TenantTx,
    ctx: Ctx,
    actionId: string,
    note: string | null,
    quality: boolean,
  ): Promise<void> {
    const { a, r } = await this.pendingAction(tx, actionId);
    if (!quality && a.ownerId !== ctx.userId) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'clinic.quality.manage',
      });
    }
    await tx.clinicIncidentAction.update({
      where: { id: actionId },
      data: { doneAt: new Date(), doneBy: ctx.userId, doneNote: note },
    });
    await this.event(tx, ctx, r, 'action_done', a.text);
  }

  async cancelAction(tx: TenantTx, ctx: Ctx, actionId: string, reason: string): Promise<void> {
    const { a, r } = await this.pendingAction(tx, actionId);
    await tx.clinicIncidentAction.update({
      where: { id: actionId },
      data: { cancelledAt: new Date(), cancelReason: reason },
    });
    await this.event(tx, ctx, r, 'action_cancel', `${a.text} (${reason})`);
  }

  async close(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const r = await this.open(tx, id);
    if (!r.rootCause) throw new ConflictException({ code: 'INCIDENT_NO_ROOT_CAUSE' });
    const pending = await tx.clinicIncidentAction.count({
      where: { incidentId: id, doneAt: null, cancelledAt: null },
    });
    if (pending) throw new ConflictException({ code: 'INCIDENT_ACTIONS_OPEN' });
    await tx.clinicIncident.update({
      where: { id },
      data: { status: 'closed', closedAt: new Date(), closedBy: ctx.userId },
    });
    await this.event(tx, ctx, r, 'close');
  }

  async reopen(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const r = await this.locked(tx, id);
    if (r.status !== 'closed') throw new ConflictException({ code: 'INCIDENT_NOT_CLOSED' });
    await tx.clinicIncident.update({
      where: { id },
      data: { status: 'under_review', closedAt: null, closedBy: null },
    });
    await this.event(tx, ctx, r, 'reopen', reason);
  }

  /** The caller's own corrective actions still to be done: the report itself stays closed to them. */
  async myActions(tx: TenantTx, ctx: Ctx) {
    const rows = await tx.clinicIncidentAction.findMany({
      where: { ownerId: ctx.userId, doneAt: null, cancelledAt: null },
      include: { incident: { select: { number: true } } },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
    });
    return rows.map((a) => ({
      id: a.id,
      incident: incidentNo(a.incident.number),
      text: a.text,
      dueDate: fmt(a.dueDate),
    }));
  }
}
