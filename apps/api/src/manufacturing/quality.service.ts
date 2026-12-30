import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, isZero, sub } from '@trova/money';
import { toDate, fmt } from '../accounting/dates.js';
import { today } from '../projects/projects.service.js';
import { audit, type Ctx } from './common.js';
import { inspectedItems, lineKey, type Stage } from './quality-gate.js';

export interface Check {
  name: string;
  kind: 'pass' | 'measure';
  min?: string;
  max?: string;
  unit?: string;
}

export interface CheckAnswer {
  /** The check answered, so that an edited plan is noticed. */
  name: string;
  passed?: boolean;
  value?: string;
}

export interface InspectionInput {
  stage: Stage;
  receiptId?: string;
  orderLineId?: string;
  lotCode?: string;
  orderId?: string;
  inspectedQty: string;
  acceptedQty: string;
  /** One answer for each check of the plan, in its order. */
  answers: CheckAnswer[];
  note?: string;
}

const itemSelect = { id: true, sku: true, nameAr: true, baseUnit: true } as const;
const checksOf = (json: unknown) => json as Check[];

/** A measurement passes inside its limits, both of which count as inside. */
function judge(check: Check, answer: CheckAnswer) {
  if (check.kind === 'pass') {
    if (answer.passed === undefined) throw new BadRequestException({ code: 'CHECK_NOT_ANSWERED' });
    return { ...check, value: null, passed: answer.passed };
  }
  if (answer.value === undefined) throw new BadRequestException({ code: 'CHECK_NOT_ANSWERED' });
  const passed =
    (check.min === undefined || compare(answer.value, check.min) >= 0) &&
    (check.max === undefined || compare(answer.value, check.max) <= 0);
  return { ...check, value: answer.value, passed };
}

@Injectable()
export class QualityService {
  // ---------- plans ----------

  async items(tx: TenantTx) {
    return tx.item.findMany({
      where: { isStocked: true, isActive: true },
      select: itemSelect,
      orderBy: { nameAr: 'asc' },
      take: 2000,
    });
  }

  async plans(tx: TenantTx) {
    const plans = await tx.mfgQualityPlan.findMany({
      include: { item: { select: itemSelect } },
      orderBy: [{ item: { nameAr: 'asc' } }, { stage: 'asc' }],
    });
    return plans.map((p) => ({
      itemId: p.itemId,
      item: p.item,
      stage: p.stage as Stage,
      isActive: p.isActive,
      checks: checksOf(p.checks),
    }));
  }

  async savePlan(
    tx: TenantTx,
    ctx: Ctx,
    itemId: string,
    stage: Stage,
    input: { checks: Check[]; isActive: boolean },
  ) {
    const item = await tx.item.findUnique({ where: { id: itemId } });
    if (!item?.isStocked || !item.isActive) {
      throw new BadRequestException({ code: 'ITEM_NOT_STOCKABLE' });
    }
    if (new Set(input.checks.map((c) => c.name)).size !== input.checks.length) {
      throw new BadRequestException({ code: 'CHECK_NAME_DUPLICATE' });
    }
    for (const c of input.checks) {
      if (c.kind === 'pass' && (c.min !== undefined || c.max !== undefined)) {
        throw new BadRequestException({ code: 'CHECK_LIMITS_INVALID' });
      }
      if (c.kind === 'measure' && c.min === undefined && c.max === undefined) {
        throw new BadRequestException({ code: 'CHECK_LIMITS_INVALID' });
      }
      if (c.min !== undefined && c.max !== undefined && compare(c.min, c.max) > 0) {
        throw new BadRequestException({ code: 'CHECK_LIMITS_INVALID' });
      }
    }
    const data = {
      checks: input.checks as unknown as Prisma.InputJsonValue,
      isActive: input.isActive,
    };
    const plan = await tx.mfgQualityPlan.upsert({
      where: { tenantId_itemId_stage: { tenantId: ctx.tenantId, itemId, stage } },
      create: { ...data, tenantId: ctx.tenantId, itemId, stage },
      update: data,
      select: { id: true },
    });
    await audit(tx, ctx, 'quality.plan', 'mfg_quality_plan', plan.id, { itemId, stage });
    return { ok: true };
  }

  // ---------- waiting ----------

  /** Draft receipt lines and open orders whose plan has no inspection that still holds. */
  async waiting(tx: TenantTx) {
    const plans = await tx.mfgQualityPlan.findMany({ where: { isActive: true } });
    const planned = (stage: Stage) => plans.filter((p) => p.stage === stage).map((p) => p.itemId);
    // Only planned items are read, so that the limits below never hide one.
    const receipts = await tx.goodsReceipt.findMany({
      where: { status: 'draft', lines: { some: { itemId: { in: planned('receipt') } } } },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
      orderBy: { date: 'asc' },
      take: 200,
    });
    const gatedReceipt = await inspectedItems(tx, 'receipt', planned('receipt'));
    const orders = await tx.mfgOrder.findMany({
      where: { status: { in: ['planned', 'in_progress'] }, itemId: { in: planned('production') } },
      orderBy: { plannedDate: 'asc' },
      take: 500,
    });
    const gatedProduction = await inspectedItems(tx, 'production', planned('production'));
    const done = await tx.mfgInspection.findMany({
      where: {
        supersededAt: null,
        OR: [
          { receiptId: { in: receipts.map((r) => r.id) } },
          { orderId: { in: orders.map((o) => o.id) }, usedAt: null },
        ],
      },
    });
    const suppliers = await tx.supplier.findMany({
      where: { id: { in: receipts.map((r) => r.supplierId) } },
      select: { id: true, nameAr: true },
    });
    const items = await tx.item.findMany({
      where: { id: { in: [...gatedReceipt, ...gatedProduction] } },
      select: itemSelect,
    });
    const itemOf = new Map(items.map((i) => [i.id, i]));
    const planOf = new Map(plans.map((p) => [`${p.stage}:${p.itemId}`, checksOf(p.checks)]));

    const lines = [];
    for (const r of receipts) {
      const qty = new Map<
        string,
        { itemId: string; orderLineId: string; lotCode: string; qty: string }
      >();
      for (const l of r.lines.filter((x) => gatedReceipt.has(x.itemId))) {
        const key = lineKey(l.orderLineId, l.lotCode);
        const before = qty.get(key);
        qty.set(key, {
          itemId: l.itemId,
          orderLineId: l.orderLineId,
          lotCode: l.lotCode ?? '',
          qty: add(before?.qty ?? '0', l.qty.toFixed()),
        });
      }
      for (const [key, line] of qty) {
        const found = done.find(
          (i) => i.receiptId === r.id && lineKey(i.orderLineId!, i.lotCode) === key,
        );
        if (found && compare(found.acceptedQty.toFixed(), line.qty) === 0) continue;
        lines.push({
          stage: 'receipt' as const,
          receiptId: r.id,
          date: fmt(r.date),
          reference: r.deliveryRef,
          supplier: suppliers.find((s) => s.id === r.supplierId)?.nameAr ?? '',
          orderLineId: line.orderLineId,
          lotCode: line.lotCode,
          qty: line.qty,
          item: itemOf.get(line.itemId)!,
          checks: planOf.get(`receipt:${line.itemId}`)!,
        });
      }
    }
    for (const o of orders.filter((x) => gatedProduction.has(x.itemId))) {
      if (done.some((i) => i.orderId === o.id && !i.usedAt)) continue;
      lines.push({
        stage: 'production' as const,
        orderId: o.id,
        date: fmt(o.plannedDate),
        reference: o.number,
        qty: sub(o.plannedQty.toFixed(), o.producedQty?.toFixed() ?? '0'),
        item: itemOf.get(o.itemId)!,
        checks: planOf.get(`production:${o.itemId}`)!,
      });
    }
    return lines;
  }

  // ---------- inspecting ----------

  async inspect(tx: TenantTx, ctx: Ctx, input: InspectionInput) {
    if (compare(input.inspectedQty, '0') <= 0)
      throw new BadRequestException({ code: 'QTY_INVALID' });
    if (compare(input.acceptedQty, input.inspectedQty) > 0) {
      throw new BadRequestException({ code: 'ACCEPTED_ABOVE_INSPECTED' });
    }
    const target =
      input.stage === 'receipt' ? await this.receiptLine(tx, input) : await this.run(tx, input);
    const plan = await tx.mfgQualityPlan.findUnique({
      where: {
        tenantId_itemId_stage: {
          tenantId: ctx.tenantId,
          itemId: target.itemId,
          stage: input.stage,
        },
      },
    });
    if (!plan?.isActive) throw new ConflictException({ code: 'INSPECTION_PLAN_MISSING' });
    const checks = checksOf(plan.checks);
    if (
      input.answers.length !== checks.length ||
      checks.some((c, i) => input.answers[i]!.name !== c.name)
    ) {
      throw new ConflictException({ code: 'INSPECTION_PLAN_CHANGED' });
    }
    const results = checks.map((c, i) => judge(c, input.answers[i]!));
    const failed = results.some((r) => !r.passed);
    // Accepting despite a failed check is a concession, and a concession is written down.
    if (failed && !isZero(input.acceptedQty) && !input.note?.trim()) {
      throw new BadRequestException({ code: 'CONCESSION_NEEDS_NOTE' });
    }

    await tx.mfgInspection.updateMany({
      where: target.replaces,
      data: { supersededAt: new Date() },
    });
    const row = await tx.mfgInspection.create({
      data: {
        tenantId: ctx.tenantId,
        stage: input.stage,
        itemId: target.itemId,
        branchId: target.branchId,
        receiptId: input.stage === 'receipt' ? input.receiptId : null,
        orderLineId: input.stage === 'receipt' ? input.orderLineId : null,
        lotCode: input.stage === 'receipt' ? (input.lotCode ?? '') : '',
        orderId: input.stage === 'production' ? input.orderId : null,
        date: toDate(await today(tx, ctx.tenantId)),
        inspectedQty: input.inspectedQty,
        acceptedQty: input.acceptedQty,
        rejectedQty: sub(input.inspectedQty, input.acceptedQty),
        results: results as unknown as Prisma.InputJsonValue,
        note: input.note?.trim() || null,
        inspectedBy: ctx.userId,
      },
      select: { id: true },
    });
    if (target.lines) await this.keepAccepted(tx, target.lines, input.acceptedQty);
    await audit(tx, ctx, 'quality.inspect', 'mfg_inspection', row.id, {
      itemId: target.itemId,
      stage: input.stage,
      acceptedQty: input.acceptedQty,
    });
    return { id: row.id };
  }

  async list(tx: TenantTx) {
    const rows = await tx.mfgInspection.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const [items, orders, receipts] = await Promise.all([
      tx.item.findMany({
        where: { id: { in: rows.map((r) => r.itemId) } },
        select: itemSelect,
      }),
      tx.mfgOrder.findMany({
        where: { id: { in: rows.flatMap((r) => r.orderId ?? []) } },
        select: { id: true, number: true },
      }),
      tx.goodsReceipt.findMany({
        where: { id: { in: rows.flatMap((r) => r.receiptId ?? []) } },
        select: { id: true, number: true, deliveryRef: true },
      }),
    ]);
    return rows.map((r) => {
      const order = orders.find((o) => o.id === r.orderId);
      const receipt = receipts.find((m) => m.id === r.receiptId);
      return {
        id: r.id,
        stage: r.stage as Stage,
        date: fmt(r.date),
        item: items.find((i) => i.id === r.itemId)!,
        lotCode: r.lotCode,
        reference: order?.number ?? receipt?.number ?? receipt?.deliveryRef ?? null,
        inspectedQty: r.inspectedQty.toFixed(),
        acceptedQty: r.acceptedQty.toFixed(),
        rejectedQty: r.rejectedQty.toFixed(),
        results: r.results,
        note: r.note,
        superseded: r.supersededAt !== null,
      };
    });
  }

  // ---------- internals ----------

  private async receiptLine(tx: TenantTx, input: InspectionInput) {
    const { receiptId, orderLineId } = input;
    if (!receiptId || !orderLineId) throw new BadRequestException({ code: 'RECEIPT_NOT_FOUND' });
    await tx.$executeRaw`SELECT 1 FROM goods_receipts WHERE id = ${receiptId}::uuid FOR UPDATE`;
    const receipt = await tx.goodsReceipt.findUnique({
      where: { id: receiptId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!receipt) throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
    if (receipt.status !== 'draft') throw new ConflictException({ code: 'INSPECTION_TOO_LATE' });
    const lines = receipt.lines.filter(
      (l) => l.orderLineId === orderLineId && (l.lotCode ?? '') === (input.lotCode ?? ''),
    );
    if (!lines.length) throw new ConflictException({ code: 'INSPECTION_LINE_CHANGED' });
    const current = add('0', ...lines.map((l) => l.qty.toFixed()));
    if (compare(current, input.inspectedQty) !== 0) {
      throw new ConflictException({ code: 'INSPECTION_LINE_CHANGED' });
    }
    const where = {
      receiptId,
      orderLineId,
      lotCode: input.lotCode ?? '',
      supersededAt: null,
    };
    const live = await tx.mfgInspection.findFirst({ where, orderBy: { createdAt: 'desc' } });
    // The receipt still holds what was accepted: inspecting it twice would count it twice.
    if (live && compare(live.acceptedQty.toFixed(), current) === 0) {
      throw new ConflictException({ code: 'INSPECTION_EXISTS' });
    }
    return { itemId: lines[0]!.itemId, branchId: receipt.branchId, replaces: where, lines };
  }

  private async run(tx: TenantTx, input: InspectionInput) {
    const { orderId } = input;
    if (!orderId) throw new BadRequestException({ code: 'ORDER_NOT_FOUND' });
    await tx.$executeRaw`SELECT 1 FROM mfg_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    const order = await tx.mfgOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    if (order.status !== 'planned' && order.status !== 'in_progress') {
      throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    }
    return {
      itemId: order.itemId,
      branchId: order.branchId,
      replaces: { orderId, usedAt: null, supersededAt: null },
      lines: null,
    };
  }

  /** The draft receipt takes in the accepted quantity only; the rest stays with the supplier. */
  private async keepAccepted(
    tx: TenantTx,
    lines: { id: string; qty: { toFixed(): string } }[],
    accepted: string,
  ): Promise<void> {
    let left = accepted;
    for (const line of lines) {
      const qty = line.qty.toFixed();
      const take = compare(left, qty) < 0 ? left : qty;
      left = sub(left, take);
      if (isZero(take)) await tx.goodsReceiptLine.delete({ where: { id: line.id } });
      else if (compare(take, qty) < 0) {
        await tx.goodsReceiptLine.update({ where: { id: line.id }, data: { qty: take } });
      }
    }
  }
}
