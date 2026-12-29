import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, mul, roundToCurrency } from '@trova/money';
import { writeAudit } from '../common/audit.js';
import { day, ProjectsService } from './projects.service.js';

export interface EstimateInput {
  customerId: string;
  title: string;
  date: string;
  validUntil?: string | null;
  notes?: string | null;
  lines: {
    description: string;
    unit?: string | null;
    qty: string;
    unitCost: string;
    unitPrice: string;
  }[];
}

export interface ConvertInput {
  name?: string;
  code?: string;
  startDate?: string | null;
  retentionPercent?: string | null;
}

interface Ctx {
  tenantId: string;
  userId: string;
}

const toDate = (v: string) => new Date(`${v}T00:00:00Z`);

/**
 * Estimates: the items priced before a contract, each with what it should cost and what the
 * client pays. An accepted one becomes a project with those items as its contract.
 */
@Injectable()
export class EstimatesService {
  constructor(private readonly projects: ProjectsService) {}

  async list(tx: TenantTx, tenantId: string) {
    const rows = await tx.projectEstimate.findMany({
      include: { lines: true },
      orderBy: { number: 'desc' },
      take: 500,
    });
    const names = await this.customerNames(
      tx,
      rows.map((r) => r.customerId),
    );
    const currency = await this.currency(tx, tenantId);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      title: r.title,
      date: day(r.date),
      validUntil: day(r.validUntil),
      status: r.status,
      projectId: r.projectId,
      customerName: names.get(r.customerId) ?? null,
      ...this.totals(r.lines, currency),
    }));
  }

  async get(tx: TenantTx, tenantId: string, id: string) {
    const r = await this.find(tx, id);
    const customer = await tx.customer.findUniqueOrThrow({
      where: { id: r.customerId },
      select: { nameAr: true, vatNumber: true },
    });
    const currency = await this.currency(tx, tenantId);
    return {
      id: r.id,
      number: r.number,
      customerId: r.customerId,
      customerName: customer.nameAr,
      customerVatNumber: customer.vatNumber,
      title: r.title,
      date: day(r.date),
      validUntil: day(r.validUntil),
      status: r.status,
      notes: r.notes,
      projectId: r.projectId,
      ...this.totals(r.lines, currency),
      lines: r.lines.map((l) => ({
        description: l.description,
        unit: l.unit,
        qty: l.qty.toFixed(),
        unitCost: l.unitCost.toFixed(),
        unitPrice: l.unitPrice.toFixed(),
      })),
    };
  }

  async create(tx: TenantTx, ctx: Ctx, input: EstimateInput) {
    await this.expectValid(tx, input);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`project_estimate:${ctx.tenantId}`}, 0))`;
    const last = await tx.projectEstimate.aggregate({ _max: { number: true } });
    const doc = await tx.projectEstimate.create({
      data: {
        tenantId: ctx.tenantId,
        number: (last._max.number ?? 0) + 1,
        customerId: input.customerId,
        title: input.title,
        date: toDate(input.date),
        validUntil: input.validUntil ? toDate(input.validUntil) : null,
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.writeLines(tx, ctx, doc.id, input);
    await this.audit(tx, ctx, 'projects.estimate.create', doc.id, {});
    return doc;
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: EstimateInput) {
    await this.open(tx, id);
    await this.expectValid(tx, input);
    await tx.projectEstimate.update({
      where: { id },
      data: {
        customerId: input.customerId,
        title: input.title,
        date: toDate(input.date),
        validUntil: input.validUntil ? toDate(input.validUntil) : null,
        notes: input.notes ?? null,
      },
      select: { id: true },
    });
    await tx.projectEstimateLine.deleteMany({ where: { estimateId: id } });
    await this.writeLines(tx, ctx, id, input);
    await this.audit(tx, ctx, 'projects.estimate.update', id, {});
  }

  async remove(tx: TenantTx, ctx: Ctx, id: string) {
    await this.open(tx, id);
    await tx.projectEstimate.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'projects.estimate.delete', id, {});
  }

  /** «Rejected» keeps the figures for the record; «open» takes the rejection back. */
  async setStatus(tx: TenantTx, ctx: Ctx, id: string, status: 'open' | 'rejected') {
    const doc = await this.lock(tx, id);
    if (doc.status === 'converted') throw new ConflictException({ code: 'ESTIMATE_CONVERTED' });
    await tx.projectEstimate.update({ where: { id }, data: { status }, select: { id: true } });
    await this.audit(tx, ctx, 'projects.estimate.status', id, { status });
  }

  /** Makes the project: its contract is the estimate's items, its budget their expected cost. */
  async convert(tx: TenantTx, ctx: Ctx, id: string, input: ConvertInput) {
    const doc = await this.open(tx, id);
    const lines = await tx.projectEstimateLine.findMany({
      where: { estimateId: id },
      orderBy: { lineNo: 'asc' },
    });
    const currency = await this.currency(tx, ctx.tenantId);
    const totals = this.totals(lines, currency);
    const project = await this.projects.create(tx, ctx, {
      name: input.name ?? doc.title,
      code: input.code,
      customerId: doc.customerId,
      startDate: input.startDate ?? null,
      contractValue: totals.price,
      budget: totals.cost,
    });
    await tx.projectContractLine.createMany({
      data: lines.map((l) => ({
        tenantId: ctx.tenantId,
        projectId: project.id,
        lineNo: l.lineNo,
        description: l.unit ? `${l.description} (${l.unit})` : l.description,
        qty: l.qty,
        unitPrice: l.unitPrice,
        unitCost: l.unitCost,
      })),
    });
    if (input.retentionPercent) {
      await tx.project.update({
        where: { id: project.id },
        data: { retentionPercent: input.retentionPercent },
        select: { id: true },
      });
    }
    await tx.projectEstimate.update({
      where: { id },
      data: { status: 'converted', projectId: project.id },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'projects.estimate.convert', id, { projectId: project.id });
    return { projectId: project.id };
  }

  // ---------- internals ----------

  private totals(
    lines: {
      qty: { toFixed(): string };
      unitCost: { toFixed(): string };
      unitPrice: { toFixed(): string };
    }[],
    currency: string,
  ) {
    const sum = (pick: (l: (typeof lines)[number]) => string) =>
      add('0', ...lines.map((l) => roundToCurrency(mul(l.qty.toFixed(), pick(l)), currency)));
    return { cost: sum((l) => l.unitCost.toFixed()), price: sum((l) => l.unitPrice.toFixed()) };
  }

  private async expectValid(tx: TenantTx, input: EstimateInput) {
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { id: true },
    });
    if (!customer) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
    // Both are YYYY-MM-DD, so they order as text.
    if (input.validUntil && input.validUntil < input.date) {
      throw new BadRequestException({ code: 'VALID_BEFORE_DATE' });
    }
  }

  private async writeLines(tx: TenantTx, ctx: Ctx, estimateId: string, input: EstimateInput) {
    await tx.projectEstimateLine.createMany({
      data: input.lines.map((l, i) => ({
        tenantId: ctx.tenantId,
        estimateId,
        lineNo: i + 1,
        description: l.description,
        unit: l.unit || null,
        qty: l.qty,
        unitCost: l.unitCost,
        unitPrice: l.unitPrice,
      })),
    });
  }

  private async find(tx: TenantTx, id: string) {
    const doc = await tx.projectEstimate.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!doc) throw new NotFoundException({ code: 'ESTIMATE_NOT_FOUND' });
    return doc;
  }

  private async lock(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM project_estimates WHERE id = ${id}::uuid FOR UPDATE`;
    return this.find(tx, id);
  }

  private async open(tx: TenantTx, id: string) {
    const doc = await this.lock(tx, id);
    if (doc.status !== 'open') throw new ConflictException({ code: 'ESTIMATE_NOT_OPEN' });
    return doc;
  }

  private async customerNames(tx: TenantTx, ids: string[]) {
    const rows = await tx.customer.findMany({
      where: { id: { in: ids } },
      select: { id: true, nameAr: true },
    });
    return new Map(rows.map((c) => [c.id, c.nameAr]));
  }

  private async currency(tx: TenantTx, tenantId: string): Promise<string> {
    const t = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    return t.baseCurrency;
  }

  private audit(
    tx: TenantTx,
    ctx: Ctx,
    action: string,
    entityId: string,
    after: Record<string, string>,
  ) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'project_estimate',
      entityId,
      after,
    });
  }
}
