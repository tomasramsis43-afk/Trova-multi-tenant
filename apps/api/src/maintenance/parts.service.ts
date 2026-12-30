import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { StockService } from '../inventory/stock.service.js';
import { currencyOf } from '../manufacturing/common.js';
import { today } from '../projects/projects.service.js';
import { controlAccount, costAdjustmentLines } from '../sales/posting.js';
import { audit, type Ctx } from './common.js';
import { expectVisible, lockOrder, type Viewer } from './orders.service.js';
import { expectNoPendingQuote } from './quotes.service.js';

export interface IssueInput {
  /** Becomes the issue's id, so sending the request again finds it. */
  requestId?: string;
  warehouseId: string;
  date: string;
  lines: { itemId: string; qty: string; lotCode?: string }[];
}

const SOURCE = 'maintenance_parts';
const ENTRY_SOURCE = 'maintenance.parts';

/**
 * Spare parts out of stock and back. Each step writes at most one journal entry, so that the
 * inventory account stays equal to the stock value.
 */
@Injectable()
export class PartsService {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
  ) {}

  /** What can be issued from a warehouse, with what it holds. */
  async items(tx: TenantTx, warehouseId: string, q?: string) {
    await this.warehouse(tx, warehouseId);
    const contains = { contains: q ?? '', mode: 'insensitive' } as const;
    const items = await tx.item.findMany({
      where: {
        isStocked: true,
        isActive: true,
        ...(q
          ? {
              OR: [
                { sku: contains },
                { nameAr: contains },
                { barcode: contains },
                { extraBarcodes: { some: { code: contains } } },
              ],
            }
          : {}),
      },
      select: { id: true, sku: true, nameAr: true, baseUnit: true, tracking: true },
      orderBy: { sku: 'asc' },
      take: 30,
    });
    const ids = items.map((i) => i.id);
    const balances = await tx.stockBalance.findMany({
      where: { warehouseId, itemId: { in: ids } },
      select: { itemId: true, qty: true },
    });
    const tracked = items.filter((i) => i.tracking !== 'none').map((i) => i.id);
    const lots = tracked.length
      ? await tx.$queryRaw<
          { itemId: string; code: string; qty: string; expiryDate: string | null }[]
        >`
          SELECT item_id AS "itemId", lot_code AS code, trim_scale(sum(qty))::text AS qty,
                 max(expiry_date)::text AS "expiryDate"
            FROM stock_moves
           WHERE warehouse_id = ${warehouseId}::uuid AND item_id = ANY(${tracked}::uuid[])
             AND lot_code IS NOT NULL
           GROUP BY item_id, lot_code
          HAVING sum(qty) > 0
           ORDER BY max(expiry_date) NULLS LAST, lot_code`
      : [];
    return items.map(({ id, ...item }) => ({
      itemId: id,
      ...item,
      onHand: balances.find((b) => b.itemId === id)?.qty.toFixed() ?? '0',
      lots: lots.filter((l) => l.itemId === id).map(({ itemId: _, ...l }) => l),
    }));
  }

  async issue(
    tx: TenantTx,
    ctx: Ctx,
    viewer: Viewer,
    orderId: string,
    input: IssueInput,
  ): Promise<{ id: string }> {
    // The order is locked, so two sends of one request queue here.
    const order = await lockOrder(tx, orderId);
    expectVisible(order, viewer);
    const lines = input.lines
      .map((l) => ({ ...l, key: `${l.itemId}:${l.lotCode ?? ''}` }))
      // One order of stock locks for everybody.
      .sort((a, b) => a.key.localeCompare(b.key));
    // Before the order's state: parts already issued are answered even if it closed since.
    const earlier = input.requestId
      ? await tx.maintPartIssue.findUnique({
          where: { id: input.requestId },
          include: { lines: { orderBy: { lineNo: 'asc' } } },
        })
      : null;
    if (earlier) {
      const same =
        earlier.orderId === orderId &&
        earlier.createdBy === ctx.userId &&
        earlier.warehouseId === input.warehouseId &&
        fmt(earlier.date) === input.date &&
        earlier.lines.length === lines.length &&
        lines.every((l, i) => {
          const was = earlier.lines[i]!;
          return (
            was.itemId === l.itemId &&
            (was.lotCode ?? undefined) === l.lotCode &&
            compare(was.qty.toFixed(), l.qty) === 0
          );
        });
      if (!same) throw new ConflictException({ code: 'PARTS_REQUEST_REUSED' });
      return { id: earlier.id };
    }
    this.expectOpen(order);
    await expectNoPendingQuote(tx, order.id);
    const date = await this.pastDay(tx, ctx, input.date);
    if (new Set(lines.map((l) => l.key)).size !== lines.length) {
      throw new BadRequestException({ code: 'DUPLICATE_ITEM' });
    }
    const warehouse = await this.warehouse(tx, input.warehouseId);
    const settings = await tx.maintSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const account = settings?.partsAccountId;
    if (!account) throw new ConflictException({ code: 'MAINT_ACCOUNT_MISSING' });

    const issue = await tx.maintPartIssue.create({
      data: {
        id: input.requestId,
        tenantId: ctx.tenantId,
        orderId,
        warehouseId: input.warehouseId,
        date,
        cost: '0',
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    const rows = [];
    for (const [i, l] of lines.entries()) {
      const r = await this.stock.issue(tx, ctx, {
        kind: 'internal_use',
        itemId: l.itemId,
        warehouseId: input.warehouseId,
        date,
        sourceType: SOURCE,
        sourceId: issue.id,
        qty: l.qty,
        lotCode: l.lotCode,
        idempotencyKey: `maint:${issue.id}:out:${i + 1}`,
      });
      rows.push({
        tenantId: ctx.tenantId,
        issueId: issue.id,
        lineNo: i + 1,
        itemId: l.itemId,
        qty: r.qty,
        cost: r.totalCost,
        lotCode: l.lotCode ?? null,
      });
    }
    await tx.maintPartLine.createMany({ data: rows });
    const cost = roundToCurrency(
      add('0', ...rows.map((r) => r.cost)),
      await currencyOf(tx, ctx.tenantId),
    );
    await tx.maintPartIssue.update({
      where: { id: issue.id },
      data: { cost },
      select: { id: true },
    });
    if (!isZero(cost)) {
      await this.journal.postSystemEntry(tx, ctx, {
        date,
        branchId: warehouse.branchId,
        sourceType: ENTRY_SOURCE,
        sourceId: issue.id,
        memo: order.number,
        lines: [
          { accountId: account, debit: cost },
          { accountId: await controlAccount(tx, 'inventory'), credit: cost },
        ],
      });
    }
    await audit(tx, ctx, 'parts.issue', 'maint_order', orderId, {
      number: order.number,
      issueId: issue.id,
    });
    return issue;
  }

  /** All that is still out, or only the quantities named. */
  async giveBack(
    tx: TenantTx,
    ctx: Ctx,
    viewer: Viewer,
    orderId: string,
    issueId: string,
    input: { date: string; reason?: string; lines?: { lineNo: number; qty: string }[] },
  ): Promise<void> {
    const order = await this.openOrder(tx, viewer, orderId);
    const issue = await tx.maintPartIssue.findFirst({
      where: { id: issueId, orderId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!issue) throw new NotFoundException({ code: 'PARTS_NOT_FOUND' });
    if (issue.returnedOn) throw new ConflictException({ code: 'PARTS_ALREADY_RETURNED' });
    const date = await this.pastDay(tx, ctx, input.date);
    if (date < issue.date) throw new BadRequestException({ code: 'DATE_BEFORE_START' });
    const warehouse = await this.warehouse(tx, issue.warehouseId);
    const currency = await currencyOf(tx, ctx.tenantId);

    const left = new Map(
      issue.lines.map((l) => [l.lineNo, sub(l.qty.toFixed(), l.returnedQty.toFixed())]),
    );
    const wanted =
      input.lines ??
      [...left].filter(([, qty]) => !isZero(qty)).map(([lineNo, qty]) => ({ lineNo, qty }));
    if (new Set(wanted.map((w) => w.lineNo)).size !== wanted.length) {
      throw new BadRequestException({ code: 'DUPLICATE_LINE' });
    }
    const back = await tx.maintPartReturn.create({
      data: {
        tenantId: ctx.tenantId,
        issueId,
        date,
        cost: '0',
        reason: input.reason ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });

    let adjustment = '0';
    let total = '0';
    for (const l of issue.lines) {
      const want = wanted.find((w) => w.lineNo === l.lineNo);
      if (!want) continue;
      const out = left.get(l.lineNo)!;
      if (compare(want.qty, out) > 0 || isZero(out)) {
        throw new ConflictException({ code: 'RETURN_EXCEEDS_ISSUE' });
      }
      // The last of a line takes what is left of its cost, so rounding never strands any.
      const cost =
        compare(want.qty, out) === 0
          ? sub(l.cost.toFixed(), l.returnedCost.toFixed())
          : div(mul(l.cost.toFixed(), want.qty), l.qty.toFixed(), 6);
      const r = await this.stock.receive(tx, ctx, {
        kind: 'return_in',
        itemId: l.itemId,
        warehouseId: issue.warehouseId,
        date,
        sourceType: SOURCE,
        sourceId: issueId,
        qty: want.qty,
        totalCost: cost,
        lotCode: l.lotCode ?? undefined,
        idempotencyKey: `maint:${back.id}:back:${l.lineNo}`,
      });
      await tx.maintPartLine.update({
        where: {
          tenantId_issueId_lineNo: { tenantId: ctx.tenantId, issueId, lineNo: l.lineNo },
        },
        data: {
          returnedQty: add(l.returnedQty.toFixed(), want.qty),
          returnedCost: add(l.returnedCost.toFixed(), cost),
        },
        select: { lineNo: true },
      });
      left.set(l.lineNo, sub(out, want.qty));
      total = add(total, cost);
      adjustment = add(adjustment, r.costAdjustment);
    }
    if (wanted.some((w) => !left.has(w.lineNo))) {
      throw new NotFoundException({ code: 'PARTS_NOT_FOUND' });
    }

    const whole = [...left.values()].every((q) => isZero(q));
    const unbooked = sub(issue.cost.toFixed(), issue.returnedCost.toFixed());
    const rounded = roundToCurrency(total, currency);
    const amount = whole || compare(rounded, unbooked) > 0 ? unbooked : rounded;
    const lines: LineInput[] = [
      ...(await this.mirror(tx, issueId, amount)),
      ...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, currency)),
    ];
    if (lines.length) {
      await this.journal.postSystemEntry(tx, ctx, {
        date,
        branchId: warehouse.branchId,
        sourceType: ENTRY_SOURCE,
        sourceId: back.id,
        purpose: 'reverse',
        memo: input.reason ?? order.number,
        lines,
      });
    }
    await tx.maintPartReturn.update({
      where: { id: back.id },
      data: { cost: amount },
      select: { id: true },
    });
    await tx.maintPartIssue.update({
      where: { id: issueId },
      data: {
        returnedCost: add(issue.returnedCost.toFixed(), amount),
        ...(whole ? { returnedOn: date, returnReason: input.reason ?? null } : {}),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'parts.return', 'maint_order', orderId, {
      number: order.number,
      issueId,
    });
  }

  // ---------- internals ----------

  /**
   * The original entry the other way round, on the account it debited, so that changing the
   * settings meanwhile strands nothing.
   */
  private async mirror(tx: TenantTx, issueId: string, amount: string): Promise<LineInput[]> {
    const debit = await tx.journalLine.findFirst({
      where: {
        debitBase: { gt: 0 },
        entry: { sourceType: ENTRY_SOURCE, sourceId: issueId, purpose: 'main' },
      },
      select: { accountId: true },
    });
    if (!debit || isZero(amount)) return [];
    return [
      { accountId: await controlAccount(tx, 'inventory'), debit: amount },
      { accountId: debit.accountId, credit: amount },
    ];
  }

  private async openOrder(tx: TenantTx, viewer: Viewer, id: string) {
    const order = await lockOrder(tx, id);
    expectVisible(order, viewer);
    this.expectOpen(order);
    return order;
  }

  private expectOpen(order: { status: string }): void {
    if (order.status !== 'open' && order.status !== 'in_progress') {
      throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    }
  }

  private async warehouse(tx: TenantTx, id: string) {
    const warehouse = await tx.warehouse.findUnique({
      where: { id },
      select: { branchId: true },
    });
    if (!warehouse) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND' });
    return warehouse;
  }

  private async pastDay(tx: TenantTx, ctx: Ctx, value: string): Promise<Date> {
    const date = toDate(value);
    if (value > (await today(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'FUTURE_DATE' });
    }
    return date;
  }
}
