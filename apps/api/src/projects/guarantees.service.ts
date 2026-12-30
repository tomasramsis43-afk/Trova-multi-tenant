import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { writeAudit } from '../common/audit.js';
import { day, today } from './projects.service.js';

export interface GuaranteeInput {
  projectId?: string | null;
  type: 'bid' | 'performance' | 'advance' | 'retention' | 'other';
  bank: string;
  number: string;
  beneficiary: string;
  amount: string;
  issueDate: string;
  expiryDate: string;
  notes?: string | null;
}

interface Ctx {
  tenantId: string;
  userId: string;
}

/** A guarantee this close to its end is flagged, to be extended or asked back in time. */
export const EXPIRY_WARNING_DAYS = 30;

const daysBetween = (from: string, to: string) =>
  Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86_400_000);

/** Letters of guarantee: what each bank has guaranteed, to whom, and until when. */
@Injectable()
export class GuaranteesService {
  async list(tx: TenantTx, tenantId: string) {
    const rows = await tx.projectGuarantee.findMany({
      orderBy: [{ status: 'asc' }, { expiryDate: 'asc' }, { id: 'asc' }],
      take: 1000,
    });
    const projects = new Map(
      (
        await tx.project.findMany({
          where: { id: { in: rows.flatMap((r) => (r.projectId ? [r.projectId] : [])) } },
          select: { id: true, code: true, name: true },
        })
      ).map((p) => [p.id, p]),
    );
    const now = await today(tx, tenantId);
    const items = rows.map((r) => {
      const expiryDate = day(r.expiryDate)!;
      const daysLeft = daysBetween(now, expiryDate);
      return {
        id: r.id,
        projectId: r.projectId,
        project: r.projectId ? (projects.get(r.projectId) ?? null) : null,
        type: r.type,
        bank: r.bank,
        number: r.number,
        beneficiary: r.beneficiary,
        amount: r.amount.toString(),
        issueDate: day(r.issueDate)!,
        expiryDate,
        status: r.status,
        closedOn: day(r.closedOn),
        notes: r.notes,
        daysLeft,
        // Only one still out can run out.
        warning:
          r.status !== 'active'
            ? null
            : daysLeft < 0
              ? 'expired'
              : daysLeft <= EXPIRY_WARNING_DAYS
                ? 'expiring'
                : null,
      };
    });
    const active = items.filter((i) => i.status === 'active');
    return {
      items,
      outstanding: active.reduce((sum, i) => add(sum, i.amount), '0'),
      expiring: active.filter((i) => i.warning === 'expiring').length,
      expired: active.filter((i) => i.warning === 'expired').length,
    };
  }

  async create(tx: TenantTx, ctx: Ctx, input: GuaranteeInput) {
    await this.numbering(tx, ctx);
    await this.check(tx, input);
    const row = await tx.projectGuarantee.create({
      data: { ...this.data(input), tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'projects.guarantee.create', row.id, this.facts(input));
    return row;
  }

  /** Also how one is extended: the new end date, kept in the audit log with the old one. */
  async update(tx: TenantTx, ctx: Ctx, id: string, input: GuaranteeInput) {
    await this.numbering(tx, ctx);
    const old = await this.lock(tx, id);
    if (old.status !== 'active') throw new ConflictException({ code: 'GUARANTEE_CLOSED' });
    await this.check(tx, input, id, old.projectId);
    await tx.projectGuarantee.update({
      where: { id },
      data: this.data(input),
      select: { id: true },
    });
    await this.audit(tx, ctx, 'projects.guarantee.update', id, {
      ...this.facts(input),
      previousExpiry: day(old.expiryDate)!,
    });
  }

  /** `released`: the bank got it back. `called`: the beneficiary was paid. `active` undoes. */
  async setStatus(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { status: 'active' | 'released' | 'called'; date?: string },
  ) {
    const old = await this.lock(tx, id);
    let closedOn: Date | null = null;
    if (input.status !== 'active') {
      if (old.status !== 'active') throw new ConflictException({ code: 'GUARANTEE_CLOSED' });
      const now = await today(tx, ctx.tenantId);
      const date = input.date ?? now;
      if (date > now) throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
      if (date < day(old.issueDate)!) {
        throw new BadRequestException({ code: 'CLOSED_BEFORE_ISSUE' });
      }
      closedOn = toDate(date);
    }
    await tx.projectGuarantee.update({
      where: { id },
      data: { status: input.status, closedOn },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'projects.guarantee.status', id, { status: input.status });
  }

  /** For one entered by mistake; one that was closed is a record and stays. */
  async remove(tx: TenantTx, ctx: Ctx, id: string) {
    const old = await this.lock(tx, id);
    if (old.status !== 'active') throw new ConflictException({ code: 'GUARANTEE_CLOSED' });
    await tx.attachment.deleteMany({ where: { parentType: 'bank_guarantee', parentId: id } });
    await tx.projectGuarantee.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'projects.guarantee.delete', id, {
      bank: old.bank,
      number: old.number,
    });
  }

  /** One writer of the company's letters at a time, so that a number is not taken twice. */
  private async numbering(tx: TenantTx, ctx: Ctx) {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`guarantees:${ctx.tenantId}`}, 0))`;
  }

  private data(input: GuaranteeInput) {
    return {
      projectId: input.projectId ?? null,
      type: input.type,
      bank: input.bank,
      number: input.number,
      beneficiary: input.beneficiary,
      amount: input.amount,
      issueDate: toDate(input.issueDate),
      expiryDate: toDate(input.expiryDate),
      notes: input.notes ?? null,
    };
  }

  private facts(input: GuaranteeInput) {
    return {
      bank: input.bank,
      number: input.number,
      amount: input.amount,
      expiryDate: input.expiryDate,
    };
  }

  private async check(tx: TenantTx, input: GuaranteeInput, id?: string, was?: string | null) {
    if (input.expiryDate < input.issueDate) {
      throw new BadRequestException({ code: 'EXPIRY_BEFORE_ISSUE' });
    }
    if (input.projectId && input.projectId !== was) {
      // Shared with the project's delete, which counts its guarantees.
      await tx.$executeRaw`SELECT 1 FROM projects WHERE id = ${input.projectId}::uuid FOR SHARE`;
      if (!(await tx.project.count({ where: { id: input.projectId } }))) {
        throw new BadRequestException({ code: 'PROJECT_NOT_FOUND' });
      }
    }
    const taken = await tx.projectGuarantee.findFirst({
      where: { bank: input.bank, number: input.number, ...(id ? { id: { not: id } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException({ code: 'GUARANTEE_EXISTS' });
  }

  private async lock(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM project_guarantees WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.projectGuarantee.findUnique({ where: { id } });
    if (!row) throw new NotFoundException({ code: 'GUARANTEE_NOT_FOUND' });
    return row;
  }

  private audit(tx: TenantTx, ctx: Ctx, action: string, id: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'project_guarantee',
      entityId: id,
      after: after as Record<string, string>,
    });
  }
}
