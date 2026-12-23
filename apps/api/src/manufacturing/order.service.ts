import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, allocate, compare, isZero, roundToCurrency, shareOf, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { StockService, type MoveResult } from '../inventory/stock.service.js';
import { today } from '../projects/projects.service.js';
import { controlAccount, costAdjustmentLines } from '../sales/posting.js';
import { audit, currencyOf, type Ctx } from './common.js';

export interface Material {
  itemId: string;
  qty: string;
  lotCode?: string;
}

export interface FinishInput {
  date: string;
  materials: Material[];
  outputs: { qty: string; lotCode?: string; expiryDate?: string }[];
  scrapQty?: string;
  labourCost?: string;
  overheadCost?: string;
}

interface Consumed {
  itemId: string;
  /** '' for an untracked item. */
  lotCode: string;
  qty: string;
  cost: string;
}

type Order = Awaited<ReturnType<ManufacturingOrderService['lock']>>;

const keyOf = (itemId: string, lotCode = '') => `${itemId}:${lotCode}`;
const sum = (values: string[]) => add('0', ...values);

/** `total` over the rows by what each cost, so the parts add up to it exactly. */
function byCost(total: string, rows: Consumed[]): string[] {
  const costs = rows.map((r) => r.cost);
  return isZero(sum(costs)) ? costs.map(() => '0') : allocate(total, costs, 6);
}

/** Debit when positive, credit when negative, nothing when zero. */
function line(accountId: string, amount: string): LineInput[] {
  if (isZero(amount)) return [];
  return compare(amount, '0') > 0
    ? [{ accountId, debit: amount }]
    : [{ accountId, credit: sub('0', amount) }];
}

/**
 * Production orders that move stock and money. Every step locks the order, runs in the
 * caller's transaction and writes at most one journal entry, so that the inventory account
 * stays equal to the stock value and work in progress to the open orders' wip_amount.
 */
@Injectable()
export class ManufacturingOrderService {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
  ) {}

  async start(tx: TenantTx, ctx: Ctx, id: string, input: { date: string; materials: Material[] }) {
    const order = await this.lock(tx, id);
    if (order.status !== 'planned') throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    const date = await this.stepDate(tx, ctx, input.date);
    const wanted = this.wanted(order, input.materials);
    const rows: Consumed[] = [];
    for (const [key, m] of [...wanted].sort(([a], [b]) => a.localeCompare(b))) {
      const r = await this.issueMaterial(tx, ctx, order, date, `start:${key}`, m, m.qty);
      rows.push({ itemId: m.itemId, lotCode: m.lotCode ?? '', qty: r.qty, cost: r.totalCost });
    }
    const currency = await currencyOf(tx, ctx.tenantId);
    const wip = roundToCurrency(sum(rows.map((r) => r.cost)), currency);
    await this.writeConsumption(tx, ctx, id, rows);
    if (!isZero(wip)) {
      await this.post(tx, ctx, order, 'start', date, [
        ...line(await this.account(tx, ctx, 'wip'), wip),
        ...line(await controlAccount(tx, 'inventory'), sub('0', wip)),
      ]);
    }
    await tx.mfgOrder.update({
      where: { id },
      data: { status: 'in_progress', startedOn: date, wipAmount: wip },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.start', 'mfg_order', id, { number: order.number });
    return { status: 'in_progress' as const };
  }

  async finish(tx: TenantTx, ctx: Ctx, id: string, input: FinishInput) {
    const order = await this.lock(tx, id);
    if (order.status !== 'planned' && order.status !== 'in_progress') {
      throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    }
    const date = await this.stepDate(tx, ctx, input.date, order.startedOn);
    const currency = await currencyOf(tx, ctx.tenantId);
    const money = (v: string) => roundToCurrency(v, currency);
    const labour = money(input.labourCost ?? order.labourCost.toFixed());
    const overhead = money(input.overheadCost ?? order.overheadCost.toFixed());
    const wanted = this.wanted(order, input.materials);
    if (!wanted.size && isZero(labour) && isZero(overhead)) {
      throw new ConflictException({ code: 'ORDER_HAS_NO_COST' });
    }

    const had = new Map(
      (await this.consumption(tx, id)).map((r) => [keyOf(r.itemId, r.lotCode), r]),
    );
    const rows: Consumed[] = [];
    let taken = '0';
    let returned = '0';
    let adjustment = '0';
    for (const key of [...new Set([...had.keys(), ...wanted.keys()])].sort()) {
      const before = had.get(key);
      const want = wanted.get(key);
      const row: Consumed = before ?? {
        itemId: want!.itemId,
        lotCode: want!.lotCode ?? '',
        qty: '0',
        cost: '0',
      };
      const delta = sub(want?.qty ?? '0', row.qty);
      let { cost } = row;
      if (compare(delta, '0') > 0) {
        const r = await this.issueMaterial(tx, ctx, order, date, `finish:${key}`, want!, delta);
        taken = add(taken, r.totalCost);
        cost = add(cost, r.totalCost);
      } else if (compare(delta, '0') < 0) {
        const back = sub('0', delta);
        const share = shareOf(row.cost, row.qty, '0', back, 6);
        const r = await this.returnMaterial(
          tx,
          ctx,
          order,
          date,
          `finish:${key}`,
          row,
          back,
          share,
        );
        returned = add(returned, r.totalCost);
        adjustment = add(adjustment, r.costAdjustment);
        cost = sub(cost, r.totalCost);
      }
      if (want) rows.push({ ...row, qty: want.qty, cost });
    }

    const wip = order.wipAmount.toFixed();
    const material = sub(add(wip, money(taken)), money(returned));
    const product = add(material, labour, overhead);

    // Split over the outputs so that they are worth the whole, to the last digit.
    const costs = allocate(
      product,
      input.outputs.map((o) => o.qty),
      6,
    );
    for (const [i, out] of input.outputs.entries()) {
      const r = await this.stock.receive(tx, ctx, {
        kind: 'production_in',
        itemId: order.itemId,
        warehouseId: order.outputWarehouseId,
        date,
        sourceType: 'manufacturing_order',
        sourceId: id,
        qty: out.qty,
        totalCost: costs[i]!,
        lotCode: out.lotCode,
        expiryDate: out.expiryDate ? toDate(out.expiryDate) : undefined,
        idempotencyKey: `mfg:${id}:finish:out:${i + 1}`,
      });
      adjustment = add(adjustment, r.costAdjustment);
    }

    const inventory = await controlAccount(tx, 'inventory');
    const absorbed = add(labour, overhead);
    const lines: LineInput[] = [
      ...line(inventory, add(product, money(returned))),
      ...line(inventory, sub('0', money(taken))),
      ...(isZero(wip) ? [] : line(await this.wipAccount(tx, id), sub('0', wip))),
      ...(isZero(absorbed)
        ? []
        : line(await this.account(tx, ctx, 'absorbed'), sub('0', absorbed))),
      ...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, currency)),
    ];
    await this.post(tx, ctx, order, 'finish', date, lines);

    await this.writeConsumption(tx, ctx, id, rows);
    await tx.mfgOrderOutput.createMany({
      data: input.outputs.map((o, i) => ({
        tenantId: ctx.tenantId,
        orderId: id,
        lineNo: i + 1,
        qty: o.qty,
        cost: costs[i]!,
        lotCode: o.lotCode ?? null,
        expiryDate: o.expiryDate ? toDate(o.expiryDate) : null,
      })),
    });
    const producedQty = sum(input.outputs.map((o) => o.qty));
    await tx.mfgOrder.update({
      where: { id },
      data: {
        status: 'done',
        finishedOn: date,
        wipAmount: '0',
        producedQty,
        scrapQty: input.scrapQty ?? '0',
        labourCost: labour,
        overheadCost: overhead,
        materialCost: material,
        productCost: product,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.finish', 'mfg_order', id, { number: order.number, producedQty });
    return { status: 'done' as const };
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason?: string) {
    const order = await this.lock(tx, id);
    if (order.status !== 'planned' && order.status !== 'in_progress') {
      throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    }
    if (order.status === 'in_progress') {
      const date = toDate(await today(tx, ctx.tenantId));
      const currency = await currencyOf(tx, ctx.tenantId);
      const rows = await this.consumption(tx, id);
      const wip = order.wipAmount.toFixed();
      const adjustment = await this.returnAll(tx, ctx, order, date, 'cancel', rows, wip);
      const lines = [
        ...line(await controlAccount(tx, 'inventory'), wip),
        ...(isZero(wip) ? [] : line(await this.wipAccount(tx, id), sub('0', wip))),
        ...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, currency)),
      ];
      await this.post(tx, ctx, order, 'cancel', date, lines, reason);
      await tx.mfgOrderConsumption.deleteMany({ where: { orderId: id } });
    }
    await tx.mfgOrder.update({
      where: { id },
      data: { status: 'cancelled', wipAmount: '0', closeReason: reason ?? null },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.cancel', 'mfg_order', id, { number: order.number });
    return { status: 'cancelled' as const };
  }

  /**
   * Undo a finished order: the product leaves at what it costs now, the materials and the
   * absorbed costs come back at what they were, and the difference is a variance.
   */
  async reverse(tx: TenantTx, ctx: Ctx, id: string, input: { date: string; reason: string }) {
    const order = await this.lock(tx, id);
    if (order.status !== 'done') throw new ConflictException({ code: 'ORDER_NOT_DONE' });
    const date = await this.stepDate(tx, ctx, input.date, order.finishedOn);
    const currency = await currencyOf(tx, ctx.tenantId);
    const money = (v: string) => roundToCurrency(v, currency);
    const outputs = await tx.mfgOrderOutput.findMany({
      where: { orderId: id },
      orderBy: { lineNo: 'asc' },
    });
    await this.expectOnHand(tx, order, outputs);

    let cost = '0';
    for (const out of outputs) {
      const r = await this.stock.issue(tx, ctx, {
        kind: 'production_undo',
        itemId: order.itemId,
        warehouseId: order.outputWarehouseId,
        date,
        sourceType: 'manufacturing_order',
        sourceId: id,
        qty: out.qty.toFixed(),
        lotCode: out.lotCode ?? undefined,
        idempotencyKey: `mfg:${id}:reverse:out:${out.lineNo}`,
      });
      cost = add(cost, r.totalCost);
    }
    const material = order.materialCost!.toFixed();
    const rows = await this.consumption(tx, id);
    const adjustment = await this.returnAll(tx, ctx, order, date, 'reverse', rows, material);

    const absorbed = add(order.labourCost.toFixed(), order.overheadCost.toFixed());
    const variance = sub(money(cost), add(material, absorbed));
    const inventory = await controlAccount(tx, 'inventory');
    const lines: LineInput[] = [
      ...line(inventory, material),
      ...(isZero(absorbed) ? [] : line(await this.account(tx, ctx, 'absorbed'), money(absorbed))),
      ...line(inventory, sub('0', money(cost))),
      ...(isZero(variance) ? [] : line(await this.account(tx, ctx, 'variance'), money(variance))),
      ...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, currency)),
    ];
    await this.post(tx, ctx, order, 'reverse', date, lines, input.reason);
    await tx.mfgOrder.update({
      where: { id },
      data: { status: 'reversed', reversedOn: date, closeReason: input.reason },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.reverse', 'mfg_order', id, {
      number: order.number,
      reason: input.reason,
    });
    return { status: 'reversed' as const };
  }

  // ---------- internals ----------

  async lock(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM mfg_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const order = await tx.mfgOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    return order;
  }

  /** Not before the step it follows, and not after the company's own today. */
  private async stepDate(tx: TenantTx, ctx: Ctx, value: string, after?: Date | null) {
    const date = toDate(value);
    if (after && date < after) throw new BadRequestException({ code: 'DATE_BEFORE_START' });
    if (value > (await today(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'FUTURE_DATE' });
    }
    return date;
  }

  /** The materials of a request by item and lot; a line of zero takes nothing. */
  private wanted(order: Order, materials: Material[]): Map<string, Material> {
    const out = new Map<string, Material>();
    const seen = new Set<string>();
    for (const m of materials) {
      if (m.itemId === order.itemId) {
        throw new BadRequestException({ code: 'RECIPE_USES_ITSELF' });
      }
      const key = keyOf(m.itemId, m.lotCode);
      if (seen.has(key)) throw new BadRequestException({ code: 'DUPLICATE_ITEM' });
      seen.add(key);
      if (!isZero(m.qty)) out.set(key, m);
    }
    return out;
  }

  private issueMaterial(
    tx: TenantTx,
    ctx: Ctx,
    order: Order,
    date: Date,
    step: string,
    material: Material,
    qty: string,
  ): Promise<MoveResult> {
    return this.stock.issue(tx, ctx, {
      kind: 'production_out',
      itemId: material.itemId,
      warehouseId: order.warehouseId,
      date,
      sourceType: 'manufacturing_order',
      sourceId: order.id,
      qty,
      lotCode: material.lotCode,
      idempotencyKey: `mfg:${order.id}:${step}`,
    });
  }

  private returnMaterial(
    tx: TenantTx,
    ctx: Ctx,
    order: Order,
    date: Date,
    step: string,
    row: Consumed,
    qty: string,
    totalCost: string,
  ): Promise<MoveResult> {
    return this.stock.receive(tx, ctx, {
      kind: 'production_return',
      itemId: row.itemId,
      warehouseId: order.warehouseId,
      date,
      sourceType: 'manufacturing_order',
      sourceId: order.id,
      qty,
      totalCost,
      lotCode: row.lotCode || undefined,
      idempotencyKey: `mfg:${order.id}:${step}`,
    });
  }

  /** Everything consumed goes back, worth `total` together. Returns the cost adjustment. */
  private async returnAll(
    tx: TenantTx,
    ctx: Ctx,
    order: Order,
    date: Date,
    step: string,
    rows: Consumed[],
    total: string,
  ): Promise<string> {
    const costs = byCost(total, rows);
    let adjustment = '0';
    for (const [i, row] of rows.entries()) {
      const key = `${step}:${keyOf(row.itemId, row.lotCode)}`;
      const r = await this.returnMaterial(tx, ctx, order, date, key, row, row.qty, costs[i]!);
      adjustment = add(adjustment, r.costAdjustment);
    }
    return adjustment;
  }

  private async consumption(tx: TenantTx, orderId: string): Promise<Consumed[]> {
    const rows = await tx.mfgOrderConsumption.findMany({
      where: { orderId },
      orderBy: [{ itemId: 'asc' }, { lotCode: 'asc' }],
    });
    return rows.map((r) => ({
      itemId: r.itemId,
      lotCode: r.lotCode,
      qty: r.qty.toFixed(),
      cost: r.cost.toFixed(),
    }));
  }

  private async writeConsumption(tx: TenantTx, ctx: Ctx, orderId: string, rows: Consumed[]) {
    await tx.mfgOrderConsumption.deleteMany({ where: { orderId } });
    await tx.mfgOrderConsumption.createMany({
      data: rows.map((r) => ({ ...r, tenantId: ctx.tenantId, orderId })),
    });
  }

  /** The product must still be there: whatever the negative stock policy, it cannot be undone. */
  private async expectOnHand(
    tx: TenantTx,
    order: Order,
    outputs: { qty: { toFixed(): string }; lotCode: string | null }[],
  ): Promise<void> {
    await tx.$executeRaw`
      SELECT 1 FROM stock_balances
       WHERE item_id = ${order.itemId}::uuid AND warehouse_id = ${order.outputWarehouseId}::uuid
       FOR UPDATE`;
    const needed = new Map<string, string>();
    for (const o of outputs) {
      const lot = o.lotCode ?? '';
      needed.set(lot, add(needed.get(lot) ?? '0', o.qty.toFixed()));
    }
    for (const [lot, qty] of needed) {
      const [row] = lot
        ? await tx.$queryRaw<{ qty: string }[]>`
            SELECT COALESCE(sum(qty), 0)::text AS qty FROM stock_moves
             WHERE item_id = ${order.itemId}::uuid AND lot_code = ${lot}
               AND warehouse_id = ${order.outputWarehouseId}::uuid`
        : await tx.$queryRaw<{ qty: string }[]>`
            SELECT qty::text AS qty FROM stock_balances
             WHERE item_id = ${order.itemId}::uuid
               AND warehouse_id = ${order.outputWarehouseId}::uuid`;
      if (compare(row?.qty ?? '0', qty) < 0) {
        throw new ConflictException({ code: 'PRODUCT_ALREADY_USED' });
      }
    }
  }

  private async account(tx: TenantTx, ctx: Ctx, account: 'wip' | 'absorbed' | 'variance') {
    const s = await tx.mfgSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const id = s?.[`${account}AccountId`];
    if (!id) throw new ConflictException({ code: 'MFG_ACCOUNT_MISSING', account });
    return id;
  }

  /**
   * The account that holds this order's work in progress is the one its start debited, so
   * that changing the settings meanwhile strands nothing.
   */
  private async wipAccount(tx: TenantTx, orderId: string): Promise<string> {
    const debit = await tx.journalLine.findFirstOrThrow({
      where: {
        debitBase: { gt: 0 },
        account: { controlKind: null },
        entry: { sourceType: 'manufacturing.order', sourceId: orderId },
      },
      select: { accountId: true },
    });
    return debit.accountId;
  }

  private async post(
    tx: TenantTx,
    ctx: Ctx,
    order: Order,
    purpose: 'start' | 'finish' | 'cancel' | 'reverse',
    date: Date,
    lines: LineInput[],
    memo?: string,
  ): Promise<void> {
    if (!lines.length) return;
    await this.journal.postSystemEntry(tx, ctx, {
      date,
      branchId: order.branchId,
      sourceType: 'manufacturing.order',
      sourceId: order.id,
      purpose,
      memo: memo ?? order.number,
      lines,
    });
  }
}
