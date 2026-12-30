import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import {
  add,
  allocate,
  compare,
  div,
  isZero,
  mul,
  roundToCurrency,
  shareOf,
  sub,
} from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { StockService, type MoveResult } from '../inventory/stock.service.js';
import { today } from '../projects/projects.service.js';
import { controlAccount, costAdjustmentLines } from '../sales/posting.js';
import { sessionMinutes } from './shop-floor.service.js';
import { latestStandard } from './standard.js';
import { assertNoSubcontractBill } from './subcontract-billing.js';
import { audit, currencyOf, type Ctx } from './common.js';
import { useProductionInspection } from './quality-gate.js';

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
  /** Takes a share of the work in progress and leaves the order open. */
  partial?: boolean;
  steps?: { no: number; minutes: string }[];
  byProducts?: { itemId: string; qty: string }[];
  /** With `partial`: the number of the last part the sender saw, 0 for none. */
  expectedNo?: number;
}

interface Consumed {
  itemId: string;
  /** '' for an untracked item. */
  lotCode: string;
  qty: string;
  cost: string;
}

/** Marks the work in progress lines, so that later steps find the account again. */
const WIP_LINE = 'إنتاج تحت التشغيل';

type Order = Awaited<ReturnType<ManufacturingOrderService['lock']>>;

const keyOf = (itemId: string, lotCode = '') => `${itemId}:${lotCode}`;
const sum = (values: string[]) => add('0', ...values);
const notNegative = (v: string) => (compare(v, '0') < 0 ? '0' : v);

/** What the steps cost: their minutes, actual once known, at their centre's hourly cost. */
export function stepsCost(steps: { minutes: string; hourlyCost: string }[]): string {
  return sum(steps.map((s) => div(mul(s.minutes, s.hourlyCost), '60', 6)));
}

/** `total` over the rows by what each cost, so the parts add up to it exactly. */
function byCost(total: string, rows: Consumed[]): string[] {
  const costs = rows.map((r) => r.cost);
  return isZero(sum(costs)) ? costs.map(() => '0') : allocate(total, costs, 6);
}

/** The order must still stand where the sender saw it: a second click changes nothing. */
function expectLast(done: { no: number }[], expectedNo: number | undefined): void {
  if ((done.at(-1)?.no ?? 0) !== expectedNo) {
    throw new ConflictException({ code: 'ORDER_CHANGED' });
  }
}

/** Debit when positive, credit when negative, nothing when zero. */
function line(accountId: string, amount: string, description?: string): LineInput[] {
  if (isZero(amount)) return [];
  return compare(amount, '0') > 0
    ? [{ accountId, debit: amount, description }]
    : [{ accountId, credit: sub('0', amount), description }];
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
        ...line(await this.account(tx, ctx, 'wip'), wip, WIP_LINE),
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
    if (input.partial) return this.finishPart(tx, ctx, order, input);
    const date = await this.stepDate(tx, ctx, input.date, order.startedOn);
    await useProductionInspection(tx, order, sum(input.outputs.map((o) => o.qty)));
    const currency = await currencyOf(tx, ctx.tenantId);
    const money = (v: string) => roundToCurrency(v, currency);
    const done = await this.completions(tx, id);
    const totalLabour = money(
      (await this.actualSteps(tx, id, input)) ?? input.labourCost ?? order.labourCost.toFixed(),
    );
    const totalOverhead = money(input.overheadCost ?? order.overheadCost.toFixed());
    const labour = sub(totalLabour, sum(done.map((c) => c.labourCost)));
    const overhead = sub(totalOverhead, sum(done.map((c) => c.overheadCost)));
    const wanted = this.wanted(order, input.materials);
    if (!wanted.size && isZero(totalLabour) && isZero(totalOverhead)) {
      throw new ConflictException({ code: 'ORDER_HAS_NO_COST' });
    }

    const had = new Map(
      (await this.consumption(tx, id)).map((r) => [keyOf(r.itemId, r.lotCode), r]),
    );
    const no = await this.nextNo(tx, id);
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
      const step = `finish:${no}:${key}`;
      if (compare(delta, '0') > 0) {
        const r = await this.issueMaterial(tx, ctx, order, date, step, want!, delta);
        taken = add(taken, r.totalCost);
        cost = add(cost, r.totalCost);
      } else if (compare(delta, '0') < 0) {
        const back = sub('0', delta);
        const share = shareOf(row.cost, row.qty, '0', back, 6);
        const r = await this.returnMaterial(tx, ctx, order, date, step, row, back, share);
        returned = add(returned, r.totalCost);
        adjustment = add(adjustment, r.costAdjustment);
        cost = sub(cost, r.totalCost);
      }
      if (want) rows.push({ ...row, qty: want.qty, cost });
    }

    const wip = order.wipAmount.toFixed();
    const material = sub(add(wip, money(taken)), money(returned));
    if (compare(material, '0') < 0) {
      throw new ConflictException({ code: 'MATERIALS_ALREADY_TAKEN' });
    }
    const by = await this.receiveByProducts(tx, ctx, order, date, no, input, currency);
    const product = sub(add(material, labour, overhead), by.value);
    if (compare(product, '0') < 0) {
      throw new ConflictException({ code: 'BY_PRODUCT_VALUE_TOO_HIGH' });
    }
    adjustment = add(adjustment, by.adjustment);
    adjustment = add(
      adjustment,
      await this.receiveOutputs(tx, ctx, order, date, no, input, product),
    );

    const inventory = await controlAccount(tx, 'inventory');
    const absorbed = add(labour, overhead);
    const lines: LineInput[] = [
      ...line(inventory, add(product, by.value, money(returned))),
      ...line(inventory, sub('0', money(taken))),
      ...(isZero(wip) ? [] : line(await this.wipAccount(tx, ctx, id), sub('0', wip), WIP_LINE)),
      ...(isZero(absorbed)
        ? []
        : line(await this.account(tx, ctx, 'absorbed'), sub('0', absorbed))),
      ...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, currency)),
    ];
    await this.post(tx, ctx, order, no === 1 ? 'finish' : `finish:${no}`, date, lines);

    await this.writeConsumption(tx, ctx, id, rows);
    const all = await this.addCompletion(tx, ctx, id, done, {
      no,
      date,
      qty: sum(input.outputs.map((o) => o.qty)),
      materialCost: material,
      labourCost: labour,
      overheadCost: overhead,
      productCost: product,
    });
    await tx.mfgOrder.update({
      where: { id },
      data: {
        status: 'done',
        standardId: order.standardId ?? (await latestStandard(tx, order.itemId)),
        finishedOn: date,
        wipAmount: '0',
        ...all,
        scrapQty: input.scrapQty ?? '0',
        labourCost: totalLabour,
        overheadCost: totalOverhead,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.finish', 'mfg_order', id, {
      number: order.number,
      producedQty: all.producedQty,
    });
    return { status: 'done' as const };
  }

  /** Part of the order comes out: it takes its share of what is left, by quantity. */
  private async finishPart(tx: TenantTx, ctx: Ctx, order: Order, input: FinishInput) {
    const { id } = order;
    if (order.status !== 'in_progress') throw new ConflictException({ code: 'ORDER_NOT_STARTED' });
    const extras = [input.labourCost, input.overheadCost, input.scrapQty, input.steps];
    if (input.materials.length || input.byProducts?.length || extras.some((v) => v !== undefined)) {
      throw new BadRequestException({ code: 'PARTIAL_TAKES_OUTPUT_ONLY' });
    }
    const date = await this.stepDate(tx, ctx, input.date, order.startedOn);
    const currency = await currencyOf(tx, ctx.tenantId);
    const done = await this.completions(tx, id);
    expectLast(done, input.expectedNo);
    const qty = sum(input.outputs.map((o) => o.qty));
    const remaining = sub(order.plannedQty.toFixed(), sum(done.map((c) => c.qty)));
    if (compare(qty, remaining) >= 0) throw new ConflictException({ code: 'PARTIAL_TOO_MUCH' });
    await useProductionInspection(tx, order, qty);
    const share = (left: string) =>
      roundToCurrency(shareOf(notNegative(left), remaining, '0', qty, 6), currency);
    const wip = order.wipAmount.toFixed();
    const material = share(wip);
    const labour = share(sub(order.labourCost.toFixed(), sum(done.map((c) => c.labourCost))));
    const overhead = share(sub(order.overheadCost.toFixed(), sum(done.map((c) => c.overheadCost))));
    const product = add(material, labour, overhead);
    const no = await this.nextNo(tx, id);
    const adjustment = await this.receiveOutputs(tx, ctx, order, date, no, input, product);
    const absorbed = add(labour, overhead);
    await this.post(tx, ctx, order, no === 1 ? 'finish' : `finish:${no}`, date, [
      ...line(await controlAccount(tx, 'inventory'), product),
      ...(isZero(material)
        ? []
        : line(await this.wipAccount(tx, ctx, id), sub('0', material), WIP_LINE)),
      ...(isZero(absorbed)
        ? []
        : line(await this.account(tx, ctx, 'absorbed'), sub('0', absorbed))),
      ...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, currency)),
    ]);
    const all = await this.addCompletion(tx, ctx, id, done, {
      no,
      date,
      qty,
      materialCost: material,
      labourCost: labour,
      overheadCost: overhead,
      productCost: product,
    });
    await tx.mfgOrder.update({
      where: { id },
      data: {
        wipAmount: sub(wip, material),
        standardId: order.standardId ?? (await latestStandard(tx, order.itemId)),
        ...all,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.finish_part', 'mfg_order', id, { number: order.number, qty });
    return { status: 'in_progress' as const };
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason?: string) {
    const order = await this.lock(tx, id);
    if (order.status !== 'planned' && order.status !== 'in_progress') {
      throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    }
    if ((await this.completions(tx, id)).length) {
      throw new ConflictException({ code: 'ORDER_HAS_COMPLETIONS' });
    }
    await assertNoSubcontractBill(tx, id);
    if (order.status === 'in_progress') {
      const date = toDate(await today(tx, ctx.tenantId));
      const currency = await currencyOf(tx, ctx.tenantId);
      const rows = await this.consumption(tx, id);
      const wip = order.wipAmount.toFixed();
      const adjustment = await this.returnAll(tx, ctx, order, date, 'cancel', rows, wip);
      const lines = [
        ...line(await controlAccount(tx, 'inventory'), wip),
        ...(isZero(wip) ? [] : line(await this.wipAccount(tx, ctx, id), sub('0', wip), WIP_LINE)),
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
   * Undo the newest completion: the product leaves at what it costs now and the difference is a
   * variance. The only completion of a finished order takes the materials back with it;
   * otherwise its share returns to work in progress and the order is open again.
   */
  async reverse(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { date: string; reason: string; expectedNo: number },
  ) {
    const order = await this.lock(tx, id);
    const live = await this.completions(tx, id);
    expectLast(live, input.expectedNo);
    const last = live.at(-1);
    const isFinal = order.status === 'done';
    if (!isFinal && !(order.status === 'in_progress' && last)) {
      throw new ConflictException({ code: 'ORDER_NOT_DONE' });
    }
    // An order finished before completions were recorded has none, and is one whole.
    const whole = isFinal && live.length <= 1;
    if (whole) await assertNoSubcontractBill(tx, id);
    const date = await this.stepDate(tx, ctx, input.date, last?.date ?? order.finishedOn);
    const currency = await currencyOf(tx, ctx.tenantId);
    const money = (v: string) => roundToCurrency(v, currency);
    const outputs = (
      await tx.mfgOrderOutput.findMany({
        where: { orderId: id, completionNo: last?.no },
        orderBy: { lineNo: 'asc' },
      })
    ).map((o) => ({
      itemId: order.itemId,
      qty: o.qty.toFixed(),
      lotCode: o.lotCode,
      step: `out:${o.lineNo}`,
    }));
    const byProducts = isFinal
      ? (
          await tx.mfgOrderByproduct.findMany({
            where: { orderId: id },
            orderBy: { itemId: 'asc' },
          })
        )
          .filter((b) => b.madeQty)
          .map((b) => ({
            itemId: b.itemId,
            qty: b.madeQty!.toFixed(),
            lotCode: null,
            step: `by:${b.itemId}`,
          }))
      : [];
    const made = [...outputs, ...byProducts];
    await this.expectOnHand(tx, order.outputWarehouseId, made);

    let cost = '0';
    for (const out of made) {
      const r = await this.stock.issue(tx, ctx, {
        kind: 'production_undo',
        itemId: out.itemId,
        warehouseId: order.outputWarehouseId,
        date,
        sourceType: 'manufacturing_order',
        sourceId: id,
        qty: out.qty,
        lotCode: out.lotCode ?? undefined,
        idempotencyKey: `mfg:${id}:reverse:${last?.no ?? 0}:${out.step}`,
      });
      cost = add(cost, r.totalCost);
    }
    const material = last?.materialCost ?? order.materialCost!.toFixed();
    const absorbed = last
      ? add(last.labourCost, last.overheadCost)
      : add(order.labourCost.toFixed(), order.overheadCost.toFixed());
    const adjustment = whole
      ? await this.returnAll(
          tx,
          ctx,
          order,
          date,
          'reverse',
          await this.consumption(tx, id),
          material,
        )
      : '0';
    // What went in: the materials and the absorbed costs, by-products and product together.
    const variance = sub(money(cost), add(material, absorbed));
    const inventory = await controlAccount(tx, 'inventory');
    const back = whole
      ? line(inventory, material)
      : isZero(material)
        ? []
        : line(await this.wipAccount(tx, ctx, id), material, WIP_LINE);
    const lines: LineInput[] = [
      ...back,
      ...(isZero(absorbed) ? [] : line(await this.account(tx, ctx, 'absorbed'), money(absorbed))),
      ...line(inventory, sub('0', money(cost))),
      ...(isZero(variance) ? [] : line(await this.account(tx, ctx, 'variance'), money(variance))),
      ...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, currency)),
    ];
    const purpose = !last || last.no === 1 ? 'reverse' : (`reverse:${last.no}` as const);
    await this.post(tx, ctx, order, purpose, date, lines, input.reason);
    if (last) {
      await tx.mfgOrderCompletion.update({
        where: { tenantId_orderId_no: { tenantId: ctx.tenantId, orderId: id, no: last.no } },
        data: { reversedOn: date },
      });
    }
    if (isFinal && !whole) {
      // Open again: its steps have work to do, on the floor and in the schedule.
      await tx.mfgOrderStep.updateMany({
        where: { orderId: id },
        data: { actualMinutes: null, doneAt: null },
      });
    }
    if (isFinal) {
      await tx.mfgOrderByproduct.updateMany({
        where: { orderId: id },
        data: { madeQty: null, cost: null },
      });
    }
    await tx.mfgOrder.update({
      where: { id },
      data: whole
        ? { status: 'reversed', reversedOn: date, closeReason: input.reason }
        : {
            status: 'in_progress',
            finishedOn: null,
            scrapQty: '0',
            wipAmount: add(order.wipAmount.toFixed(), material),
            ...this.totals(live.slice(0, -1)),
          },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.reverse', 'mfg_order', id, {
      number: order.number,
      reason: input.reason,
    });
    return { status: whole ? ('reversed' as const) : ('in_progress' as const) };
  }

  // ---------- internals ----------

  /** The completions still standing, oldest first. */
  private async completions(tx: TenantTx, orderId: string) {
    const rows = await tx.mfgOrderCompletion.findMany({
      where: { orderId, reversedOn: null },
      orderBy: { no: 'asc' },
    });
    return rows.map((r) => ({
      no: r.no,
      date: r.date,
      qty: r.qty.toFixed(),
      materialCost: r.materialCost.toFixed(),
      labourCost: r.labourCost.toFixed(),
      overheadCost: r.overheadCost.toFixed(),
      productCost: r.productCost.toFixed(),
    }));
  }

  /** Numbers are never used again, reversed ones included: entries and moves carry them. */
  private async nextNo(tx: TenantTx, orderId: string): Promise<number> {
    const last = await tx.mfgOrderCompletion.aggregate({
      where: { orderId },
      _max: { no: true },
    });
    return (last._max.no ?? 0) + 1;
  }

  private totals(rows: { qty: string; materialCost: string; productCost: string }[]) {
    const of = (values: string[]) => (values.length ? sum(values) : null);
    return {
      producedQty: of(rows.map((r) => r.qty)),
      materialCost: of(rows.map((r) => r.materialCost)),
      productCost: of(rows.map((r) => r.productCost)),
    };
  }

  private async addCompletion(
    tx: TenantTx,
    ctx: Ctx,
    orderId: string,
    before: { qty: string; materialCost: string; productCost: string }[],
    row: {
      no: number;
      date: Date;
      qty: string;
      materialCost: string;
      labourCost: string;
      overheadCost: string;
      productCost: string;
    },
  ) {
    await tx.mfgOrderCompletion.create({ data: { ...row, tenantId: ctx.tenantId, orderId } });
    return this.totals([...before, row]);
  }

  /** Records the actual times and returns what they cost; undefined for an order without steps. */
  private async actualSteps(
    tx: TenantTx,
    orderId: string,
    input: FinishInput,
  ): Promise<string | undefined> {
    const steps = await tx.mfgOrderStep.findMany({ where: { orderId } });
    if (!steps.length) {
      if (input.steps?.length) throw new BadRequestException({ code: 'STEP_NOT_FOUND' });
      return undefined;
    }
    if (input.labourCost !== undefined) {
      throw new BadRequestException({ code: 'STEPS_SET_LABOUR' });
    }
    const actual = new Map((input.steps ?? []).map((s) => [s.no, s.minutes]));
    if ([...actual.keys()].some((no) => !steps.some((s) => s.no === no))) {
      throw new BadRequestException({ code: 'STEP_NOT_FOUND' });
    }
    const out = [];
    for (const s of steps) {
      // What the floor timed stands unless the supervisor writes another figure.
      const timed = Number(s.spentMinutes) + (s.runningSince ? sessionMinutes(s.runningSince) : 0);
      const minutes =
        actual.get(s.no) ?? (timed > 0 ? timed.toFixed(2) : s.plannedMinutes.toFixed());
      await tx.mfgOrderStep.updateMany({
        where: { orderId, no: s.no },
        data: { actualMinutes: minutes, runningSince: null },
      });
      out.push({ minutes, hourlyCost: s.hourlyCost.toFixed() });
    }
    return stepsCost(out);
  }

  /** By-products come in at their fixed value, which the product then does not carry. */
  private async receiveByProducts(
    tx: TenantTx,
    ctx: Ctx,
    order: Order,
    date: Date,
    no: number,
    input: FinishInput,
    currency: string,
  ) {
    const rows = await tx.mfgOrderByproduct.findMany({
      where: { orderId: order.id },
      orderBy: { itemId: 'asc' },
    });
    const given = new Map((input.byProducts ?? []).map((b) => [b.itemId, b.qty]));
    if ([...given.keys()].some((id) => !rows.some((r) => r.itemId === id))) {
      throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    }
    let value = '0';
    let adjustment = '0';
    for (const row of rows) {
      const qty = given.get(row.itemId) ?? row.plannedQty.toFixed();
      if (isZero(qty)) continue;
      const cost = roundToCurrency(mul(qty, row.unitValue.toFixed()), currency);
      const r = await this.stock.receive(tx, ctx, {
        kind: 'production_in',
        itemId: row.itemId,
        warehouseId: order.outputWarehouseId,
        date,
        sourceType: 'manufacturing_order',
        sourceId: order.id,
        qty,
        totalCost: cost,
        idempotencyKey: `mfg:${order.id}:finish:${no}:by:${row.itemId}`,
      });
      value = add(value, cost);
      adjustment = add(adjustment, r.costAdjustment);
      await tx.mfgOrderByproduct.updateMany({
        where: { orderId: order.id, itemId: row.itemId },
        data: { madeQty: qty, cost },
      });
    }
    return { value, adjustment };
  }

  /** Splits `product` over the outputs so that they are worth the whole, to the last digit. */
  private async receiveOutputs(
    tx: TenantTx,
    ctx: Ctx,
    order: Order,
    date: Date,
    no: number,
    input: FinishInput,
    product: string,
  ): Promise<string> {
    const last = await tx.mfgOrderOutput.aggregate({
      where: { orderId: order.id },
      _max: { lineNo: true },
    });
    const from = last._max.lineNo ?? 0;
    const costs = allocate(
      product,
      input.outputs.map((o) => o.qty),
      6,
    );
    let adjustment = '0';
    for (const [i, out] of input.outputs.entries()) {
      const r = await this.stock.receive(tx, ctx, {
        kind: 'production_in',
        itemId: order.itemId,
        warehouseId: order.outputWarehouseId,
        date,
        sourceType: 'manufacturing_order',
        sourceId: order.id,
        qty: out.qty,
        totalCost: costs[i]!,
        lotCode: out.lotCode,
        expiryDate: out.expiryDate ? toDate(out.expiryDate) : undefined,
        idempotencyKey: `mfg:${order.id}:finish:out:${from + i + 1}`,
      });
      adjustment = add(adjustment, r.costAdjustment);
    }
    await tx.mfgOrderOutput.createMany({
      data: input.outputs.map((o, i) => ({
        tenantId: ctx.tenantId,
        orderId: order.id,
        lineNo: from + i + 1,
        completionNo: no,
        qty: o.qty,
        cost: costs[i]!,
        lotCode: o.lotCode ?? null,
        expiryDate: o.expiryDate ? toDate(o.expiryDate) : null,
      })),
    });
    return adjustment;
  }

  /** The product must still be there: whatever the negative stock policy, it cannot be undone. */
  private async expectOnHand(
    tx: TenantTx,
    warehouseId: string,
    made: { itemId: string; qty: string; lotCode: string | null }[],
  ): Promise<void> {
    const needed = new Map<string, { itemId: string; lot: string; qty: string }>();
    for (const o of made) {
      const lot = o.lotCode ?? '';
      const key = keyOf(o.itemId, lot);
      const n = needed.get(key) ?? { itemId: o.itemId, lot, qty: '0' };
      needed.set(key, { ...n, qty: add(n.qty, o.qty) });
    }
    for (const [, { itemId, lot, qty }] of [...needed].sort(([a], [b]) => a.localeCompare(b))) {
      await tx.$executeRaw`
        SELECT 1 FROM stock_balances
         WHERE item_id = ${itemId}::uuid AND warehouse_id = ${warehouseId}::uuid
         FOR UPDATE`;
      const [row] = lot
        ? await tx.$queryRaw<{ qty: string }[]>`
            SELECT COALESCE(sum(qty), 0)::text AS qty FROM stock_moves
             WHERE item_id = ${itemId}::uuid AND lot_code = ${lot}
               AND warehouse_id = ${warehouseId}::uuid`
        : await tx.$queryRaw<{ qty: string }[]>`
            SELECT qty::text AS qty FROM stock_balances
             WHERE item_id = ${itemId}::uuid AND warehouse_id = ${warehouseId}::uuid`;
      if (compare(row?.qty ?? '0', qty) < 0) {
        throw new ConflictException({ code: 'PRODUCT_ALREADY_USED' });
      }
    }
  }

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

  private async account(tx: TenantTx, ctx: Ctx, account: 'wip' | 'absorbed' | 'variance') {
    const s = await tx.mfgSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const id = s?.[`${account}AccountId`];
    if (!id) throw new ConflictException({ code: 'MFG_ACCOUNT_MISSING', account });
    return id;
  }

  /**
   * The account that holds this order's work in progress is the one its start debited, so
   * that changing the settings meanwhile strands nothing. A start that cost nothing wrote no
   * entry: then it is the one first used after it, or else the one in the settings.
   */
  private async wipAccount(tx: TenantTx, ctx: Ctx, orderId: string): Promise<string> {
    const entry = { sourceType: 'manufacturing.order', sourceId: orderId };
    const found =
      (await tx.journalLine.findFirst({
        where: {
          debitBase: { gt: 0 },
          account: { controlKind: null },
          entry: { ...entry, purpose: 'start' },
        },
        select: { accountId: true },
      })) ??
      (await tx.journalLine.findFirst({
        where: { description: WIP_LINE, entry },
        select: { accountId: true },
      }));
    return found?.accountId ?? this.account(tx, ctx, 'wip');
  }

  private async post(
    tx: TenantTx,
    ctx: Ctx,
    order: Order,
    purpose: NonNullable<Parameters<JournalService['postSystemEntry']>[2]['purpose']>,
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
