import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { writeAudit } from '../common/audit.js';
import { BillingService } from './billing.service.js';
import { day, lockProject } from './projects.service.js';

export interface ChangeInput {
  date: string;
  title: string;
  reference?: string | null;
  lines: {
    /** Absent: a new item. Present: the item's new quantity, at its contract price. */
    contractLineId?: string;
    description?: string;
    qty: string;
    unitPrice?: string;
  }[];
}

interface Ctx {
  tenantId: string;
  userId: string;
}

const toDate = (v: string) => new Date(`${v}T00:00:00Z`);

/**
 * Change orders on a project's contract. A draft changes nothing; approving it (the client's
 * approval) adds items and moves quantities on the contract lines, never below what was claimed,
 * and moves the project's contract value by the same amount.
 */
@Injectable()
export class ChangeOrdersService {
  constructor(private readonly billing: BillingService) {}

  async list(tx: TenantTx, tenantId: string, projectId: string) {
    const orders = await tx.projectChangeOrder.findMany({
      where: { projectId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
      orderBy: { number: 'asc' },
    });
    const lines = await tx.projectContractLine.findMany({ where: { projectId } });
    const currency = await this.currency(tx, tenantId);
    const revised = add(
      '0',
      ...lines.map((l) => roundToCurrency(mul(l.qty.toFixed(), l.unitPrice.toFixed()), currency)),
    );
    const approved = add(
      '0',
      ...orders.filter((o) => o.status === 'approved').map((o) => o.value.toFixed()),
    );
    return {
      original: sub(revised, approved),
      approved,
      revised,
      rows: orders.map((o) => ({
        id: o.id,
        number: o.number,
        date: day(o.date),
        title: o.title,
        reference: o.reference,
        status: o.status,
        value: o.value.toFixed(),
        lines: o.lines.map((l) => ({
          contractLineId: l.contractLineId,
          description: l.description,
          oldQty: l.oldQty?.toFixed() ?? null,
          qty: l.qty.toFixed(),
          unitPrice: l.unitPrice.toFixed(),
          value: l.value.toFixed(),
        })),
      })),
    };
  }

  async create(tx: TenantTx, ctx: Ctx, projectId: string, input: ChangeInput) {
    await lockProject(tx, projectId, 'update');
    const { lines, value } = await this.price(tx, ctx.tenantId, projectId, input);
    const last = await tx.projectChangeOrder.aggregate({
      where: { projectId },
      _max: { number: true },
    });
    const order = await tx.projectChangeOrder.create({
      data: {
        tenantId: ctx.tenantId,
        projectId,
        number: (last._max.number ?? 0) + 1,
        date: toDate(input.date),
        title: input.title,
        reference: input.reference ?? null,
        value,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.writeLines(tx, ctx, order.id, lines);
    await this.audit(tx, ctx, 'projects.change.create', projectId, { changeId: order.id });
    return order;
  }

  async update(tx: TenantTx, ctx: Ctx, projectId: string, id: string, input: ChangeInput) {
    await lockProject(tx, projectId, 'update');
    await this.draft(tx, projectId, id);
    const { lines, value } = await this.price(tx, ctx.tenantId, projectId, input);
    await tx.projectChangeOrder.update({
      where: { id },
      data: {
        date: toDate(input.date),
        title: input.title,
        reference: input.reference ?? null,
        value,
      },
      select: { id: true },
    });
    await tx.projectChangeLine.deleteMany({ where: { changeId: id } });
    await this.writeLines(tx, ctx, id, lines);
    await this.audit(tx, ctx, 'projects.change.update', projectId, { changeId: id });
  }

  async remove(tx: TenantTx, ctx: Ctx, projectId: string, id: string) {
    await lockProject(tx, projectId, 'update');
    await this.draft(tx, projectId, id);
    await tx.projectChangeOrder.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'projects.change.delete', projectId, { changeId: id });
  }

  async approve(tx: TenantTx, ctx: Ctx, projectId: string, id: string) {
    const project = await lockProject(tx, projectId, 'update');
    const order = await this.draft(tx, projectId, id);
    // Priced again: the contract or its claims may have moved since the draft was saved.
    const stored = order.lines;
    const { lines, value } = await this.price(tx, ctx.tenantId, projectId, {
      date: day(order.date)!,
      title: order.title,
      lines: order.lines.map((l) =>
        l.contractLineId
          ? { contractLineId: l.contractLineId, qty: l.qty.toFixed() }
          : { description: l.description, qty: l.qty.toFixed(), unitPrice: l.unitPrice.toFixed() },
      ),
    });
    // What the client agreed to is what was saved: a contract that moved since needs a new look.
    const moved = stored.some((l, i) => {
      if (!l.contractLineId) return false;
      const now = lines[i]!;
      return (
        compare(l.oldQty!.toFixed(), now.oldQty!) !== 0 ||
        compare(l.unitPrice.toFixed(), now.unitPrice) !== 0
      );
    });
    if (moved) throw new ConflictException({ code: 'CHANGE_ORDER_STALE' });
    const left =
      (await tx.projectContractLine.count({ where: { projectId } })) -
      lines.filter((l) => l.contractLineId && isZero(l.qty)).length +
      lines.filter((l) => !l.contractLineId).length;
    if (left < 1) throw new ConflictException({ code: 'CHANGE_EMPTIES_CONTRACT' });
    const contractValue = project.contractValue && add(project.contractValue.toFixed(), value);
    // The value typed on the project can be less than what the order takes out.
    if (contractValue && compare(contractValue, '0') < 0) {
      throw new ConflictException({ code: 'CHANGE_BELOW_ZERO' });
    }
    const last = await tx.projectContractLine.aggregate({
      where: { projectId },
      _max: { lineNo: true },
    });
    let lineNo = last._max.lineNo ?? 0;
    for (const l of lines) {
      if (!l.contractLineId) {
        const made = await tx.projectContractLine.create({
          data: {
            tenantId: ctx.tenantId,
            projectId,
            lineNo: ++lineNo,
            description: l.description,
            qty: l.qty,
            unitPrice: l.unitPrice,
          },
          select: { id: true },
        });
        l.contractLineId = made.id;
        l.oldQty = '0';
      } else if (isZero(l.qty)) {
        await tx.projectContractLine.delete({ where: { id: l.contractLineId } });
      } else {
        await tx.projectContractLine.update({
          where: { id: l.contractLineId },
          data: { qty: l.qty },
          select: { id: true },
        });
      }
    }
    await tx.projectChangeLine.deleteMany({ where: { changeId: id } });
    await this.writeLines(tx, ctx, id, lines);
    await tx.projectChangeOrder.update({
      where: { id },
      data: { status: 'approved', value, approvedAt: new Date(), approvedBy: ctx.userId },
      select: { id: true },
    });
    if (contractValue) {
      await tx.project.update({
        where: { id: projectId },
        data: { contractValue },
        select: { id: true },
      });
    }
    await this.audit(tx, ctx, 'projects.change.approve', projectId, { changeId: id, value });
  }

  // ---------- internals ----------

  private async price(tx: TenantTx, tenantId: string, projectId: string, input: ChangeInput) {
    if (!input.lines.length) throw new BadRequestException({ code: 'CHANGE_NO_LINES' });
    const named = input.lines.flatMap((l) => l.contractLineId ?? []);
    if (new Set(named).size !== named.length) {
      throw new BadRequestException({ code: 'DUPLICATE_LINE' });
    }
    const contract = new Map(
      (await tx.projectContractLine.findMany({ where: { projectId } })).map((l) => [l.id, l]),
    );
    const claimed = await this.billing.claimedTotals(tx, projectId);
    const currency = await this.currency(tx, tenantId);
    const worth = (qty: string, price: string) => roundToCurrency(mul(qty, price), currency);
    const lines = [];
    for (const l of input.lines) {
      if (!l.contractLineId) {
        if (!l.description || l.unitPrice === undefined || compare(l.qty, '0') <= 0) {
          throw new BadRequestException({ code: 'CHANGE_LINE_INCOMPLETE' });
        }
        lines.push({
          contractLineId: null as string | null,
          description: l.description,
          oldQty: null as string | null,
          qty: l.qty,
          unitPrice: l.unitPrice,
          value: worth(l.qty, l.unitPrice),
        });
        continue;
      }
      const line = contract.get(l.contractLineId);
      if (!line) throw new BadRequestException({ code: 'CONTRACT_LINE_NOT_FOUND' });
      const before = line.qty.toFixed();
      const price = line.unitPrice.toFixed();
      if (compare(l.qty, before) === 0) {
        throw new BadRequestException({ code: 'CHANGE_LINE_UNCHANGED' });
      }
      if (compare(l.qty, claimed.get(line.id)?.qty ?? '0') < 0) {
        throw new ConflictException({ code: 'CONTRACT_LINE_CLAIMED' });
      }
      // A line a claim ever named stays, even when that claim was cancelled.
      if (
        isZero(l.qty) &&
        (await tx.projectClaimLine.count({ where: { contractLineId: line.id } }))
      ) {
        throw new ConflictException({ code: 'CONTRACT_LINE_IN_HISTORY' });
      }
      lines.push({
        contractLineId: line.id as string | null,
        description: line.description,
        oldQty: before as string | null,
        qty: l.qty,
        unitPrice: price,
        value: sub(worth(l.qty, price), worth(before, price)),
      });
    }
    return { lines, value: add('0', ...lines.map((l) => l.value)) };
  }

  private async writeLines(
    tx: TenantTx,
    ctx: Ctx,
    changeId: string,
    lines: Awaited<ReturnType<ChangeOrdersService['price']>>['lines'],
  ) {
    await tx.projectChangeLine.createMany({
      data: lines.map((l, i) => ({ ...l, tenantId: ctx.tenantId, changeId, lineNo: i + 1 })),
    });
  }

  private async draft(tx: TenantTx, projectId: string, id: string) {
    const order = await tx.projectChangeOrder.findFirst({
      where: { id, projectId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!order) throw new NotFoundException({ code: 'CHANGE_ORDER_NOT_FOUND' });
    if (order.status !== 'draft') throw new ConflictException({ code: 'CHANGE_ORDER_APPROVED' });
    return order;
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
    projectId: string,
    after: Record<string, string>,
  ) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'project',
      entityId: projectId,
      after,
    });
  }
}
