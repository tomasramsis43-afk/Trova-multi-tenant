import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, round, roundToCurrency, sub } from '@trova/money';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { templateAccount } from '../accounting/template-accounts.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { checkProject, tagProject } from '../projects/project-link.js';
import { costAdjustmentLines } from '../sales/posting.js';
import { StockService, type StockCtx } from './stock.service.js';

export const ADJUSTMENT_DOC = 'inventory.adjustment';
const REVERSAL_DOC = 'inventory.adjustment_reversal';

export interface AdjustmentLineInput {
  itemId: string;
  /** Base unit. Above zero adds stock, below zero removes it. */
  qty: string;
  /** Cost of one unit received. Required when adding, not allowed when removing. */
  unitCost?: string;
  lotCode?: string;
  expiryDate?: Date;
}

export interface AdjustmentInput {
  kind: 'opening' | 'adjustment';
  warehouseId: string;
  date: Date;
  /** Other side of the journal entry: opening balance equity, stock loss or gain. */
  offsetAccountId: string;
  memo?: string;
  /** Material issued to a project. Left out when replacing: the document keeps what it has. */
  projectId?: string | null;
  /** The contract item of that project these materials are issued to. */
  contractLineId?: string;
  lines: AdjustmentLineInput[];
}

export type PostResult =
  { status: 'posted'; number: string } | { status: 'pending_approval'; requestId: string };

/**
 * Opening balances and stock corrections (docs/INVENTORY_RULES.md sections 2 and 4).
 * Posting writes the stock moves and one journal entry in the caller's transaction;
 * a company policy on `inventory.adjustment` can put approval in between.
 */
@Injectable()
export class StockAdjustmentService implements OnModuleInit {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.onDecided(ADJUSTMENT_DOC, async (tx, req) => {
      const ctx = { tenantId: req.tenantId, userId: req.requestedBy };
      if (req.status === 'approved') {
        await this.post(tx, ctx, req.docId);
      } else if (req.status === 'rejected') {
        await tx.stockAdjustment.update({
          where: { id: req.docId },
          data: { status: 'rejected' },
          select: { id: true },
        });
      } else if (req.status === 'cancelled') {
        await tx.stockAdjustment.update({
          where: { id: req.docId },
          data: { status: 'draft' },
          select: { id: true },
        });
      }
    });
  }

  async createDraft(tx: TenantTx, ctx: StockCtx, input: AdjustmentInput): Promise<{ id: string }> {
    await checkProject(tx, input.projectId);
    const branchId = await this.validate(tx, input, input.projectId);
    await this.checkIssue(tx, input, input.projectId, input.contractLineId);
    const doc = await tx.stockAdjustment.create({
      data: {
        tenantId: ctx.tenantId,
        branchId,
        warehouseId: input.warehouseId,
        kind: input.kind,
        date: input.date,
        offsetAccountId: input.offsetAccountId,
        memo: input.memo ?? null,
        projectId: input.projectId,
        contractLineId: input.contractLineId ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.writeLines(tx, ctx.tenantId, doc.id, input.lines);
    return doc;
  }

  async replaceDraft(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    input: AdjustmentInput,
  ): Promise<void> {
    const { projectId: was, contractLineId: wasLine } = await this.editable(tx, id);
    const projectId = input.projectId === undefined ? was : input.projectId;
    await checkProject(tx, projectId, { was });
    if (await tx.stockCount.findFirst({ where: { adjustmentId: id }, select: { id: true } })) {
      throw new ConflictException({ code: 'FROM_STOCK_COUNT' });
    }
    const branchId = await this.validate(tx, input, projectId);
    // Kept while the project stays; another project has other items.
    const contractLineId = input.contractLineId ?? (projectId === was ? wasLine : null);
    await this.checkIssue(tx, input, projectId, contractLineId);
    await tx.stockAdjustment.update({
      where: { id },
      data: {
        branchId,
        warehouseId: input.warehouseId,
        kind: input.kind,
        date: input.date,
        offsetAccountId: input.offsetAccountId,
        memo: input.memo ?? null,
        projectId,
        contractLineId,
      },
      select: { id: true },
    });
    await tx.stockAdjustmentLine.deleteMany({ where: { adjustmentId: id } });
    await this.writeLines(tx, ctx.tenantId, id, input.lines);
  }

  async deleteDraft(tx: TenantTx, id: string): Promise<void> {
    await this.editable(tx, id);
    // Throwing the draft away voids the count's result; the count itself stays closed.
    await tx.stockCount.updateMany({ where: { adjustmentId: id }, data: { adjustmentId: null } });
    await tx.stockAdjustment.delete({ where: { id }, select: { id: true } });
  }

  /** Post now, or send for approval when a company policy covers it. */
  async postOrSubmit(tx: TenantTx, ctx: StockCtx, id: string): Promise<PostResult> {
    await this.editable(tx, id);
    const doc = await tx.stockAdjustment.findUniqueOrThrow({
      where: { id },
      select: { branchId: true, warehouseId: true, lines: true },
    });
    if (doc.lines.length === 0) throw new BadRequestException({ code: 'ADJUSTMENT_NEEDS_LINES' });
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const amount = await this.estimate(
      tx,
      ctx.tenantId,
      doc.warehouseId,
      doc.lines,
      tenant.baseCurrency,
    );
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: ADJUSTMENT_DOC,
      docId: id,
      facts: { amount, currency: tenant.baseCurrency, branchId: doc.branchId },
      requestedBy: ctx.userId,
    });
    if (res.status === 'pending') {
      await tx.stockAdjustment.update({
        where: { id },
        data: { status: 'pending_approval' },
        select: { id: true },
      });
      return { status: 'pending_approval', requestId: res.requestId! };
    }
    return { status: 'posted', number: await this.post(tx, ctx, id) };
  }

  /** Move the stock, write the journal entry, number the document and close it. */
  async post(tx: TenantTx, ctx: StockCtx, id: string): Promise<string> {
    await tx.$executeRaw`SELECT 1 FROM stock_adjustments WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.stockAdjustment.findUnique({
      where: { id },
      select: {
        kind: true,
        status: true,
        date: true,
        branchId: true,
        warehouseId: true,
        offsetAccountId: true,
        memo: true,
        projectId: true,
        contractLineId: true,
        branch: { select: { code: true } },
        lines: { orderBy: { lineNo: 'asc' } },
      },
    });
    if (!doc) throw new NotFoundException({ code: 'ADJUSTMENT_NOT_FOUND' });
    if (doc.status !== 'draft' && doc.status !== 'pending_approval') {
      throw new ConflictException({ code: 'ADJUSTMENT_NOT_OPEN' });
    }
    if (doc.lines.length === 0) throw new BadRequestException({ code: 'ADJUSTMENT_NEEDS_LINES' });
    const inventory = await this.inventoryAccount(tx);
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });

    let valueIn = '0';
    let valueOut = '0';
    let adjustment = '0';
    for (const l of doc.lines) {
      const qty = l.qty.toFixed();
      const common = {
        itemId: l.itemId,
        warehouseId: doc.warehouseId,
        date: doc.date,
        sourceType: 'stock_adjustment',
        sourceId: id,
        lotCode: l.lotCode ?? undefined,
        expiryDate: l.expiryDate ?? undefined,
        idempotencyKey: `adj:${id}:${l.lineNo}`,
      };
      if (compare(qty, '0') > 0) {
        const r = await this.stock.receive(tx, ctx, {
          ...common,
          kind: doc.kind === 'opening' ? 'opening' : 'adjustment_in',
          qty,
          unitCost: l.unitCost!.toFixed(),
        });
        valueIn = add(valueIn, r.totalCost);
        adjustment = add(adjustment, r.costAdjustment);
      } else {
        const r = await this.stock.issue(tx, ctx, {
          ...common,
          kind: 'adjustment_out',
          qty: qty.replace(/^-/, ''),
        });
        valueOut = add(valueOut, r.totalCost);
      }
    }
    const inAmt = roundToCurrency(valueIn, tenant.baseCurrency);
    const outAmt = roundToCurrency(valueOut, tenant.baseCurrency);
    if (isZero(inAmt) && isZero(outAmt)) {
      throw new ConflictException({ code: 'ZERO_VALUE_ADJUSTMENT' });
    }
    const lines: LineInput[] = [];
    if (!isZero(inAmt)) {
      lines.push({ accountId: inventory.id, debit: inAmt, description: 'Stock in' });
      lines.push({ accountId: doc.offsetAccountId, credit: inAmt, description: 'Stock in' });
    }
    if (!isZero(outAmt)) {
      lines.push({ accountId: doc.offsetAccountId, debit: outAmt, description: 'Stock out' });
      lines.push({ accountId: inventory.id, credit: outAmt, description: 'Stock out' });
    }
    // Before the cost adjustment, which corrects the cost of other sales.
    await tagProject(tx, lines, doc.projectId);
    lines.push(...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, tenant.baseCurrency)));
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: doc.date,
      branchId: doc.branchId,
      sourceType: ADJUSTMENT_DOC,
      sourceId: id,
      memo: doc.memo ?? undefined,
      lines,
    });
    if (doc.contractLineId && doc.projectId) {
      await this.costToLine(tx, ctx, doc.projectId, doc.contractLineId, entry.id);
    }
    const number = await this.nextNumber(
      tx,
      ctx.tenantId,
      doc.branchId,
      doc.branch.code,
      doc.kind,
      doc.date.getUTCFullYear(),
    );
    await tx.stockAdjustment.update({
      where: { id },
      data: {
        status: 'posted',
        number,
        journalEntryId: entry.id,
        postedBy: ctx.userId,
        postedAt: new Date(),
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'inventory.adjustment.post',
      entity: 'stock_adjustment',
      entityId: id,
      after: { number, journalNumber: entry.number, valueIn: inAmt, valueOut: outAmt },
    });
    return number;
  }

  /**
   * Undo a posted adjustment with new moves and a new journal entry; the document stays as it was.
   * Stock that was added leaves at today's cost; stock that was removed comes back at exactly the
   * cost it left with. The offset account gets back what it was given, and any difference between
   * that and what the stock is worth now goes to the cost of sales account.
   */
  async reverse(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    input: { date: Date; reason: string },
  ): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM stock_adjustments WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.stockAdjustment.findUnique({
      where: { id },
      select: {
        status: true,
        date: true,
        branchId: true,
        warehouseId: true,
        offsetAccountId: true,
        journalEntryId: true,
        projectId: true,
        reversal: { select: { id: true } },
        // Last line first: what was done last is undone first.
        lines: { orderBy: { lineNo: 'desc' } },
      },
    });
    if (!doc) throw new NotFoundException({ code: 'ADJUSTMENT_NOT_FOUND' });
    if (doc.status !== 'posted') throw new ConflictException({ code: 'ADJUSTMENT_NOT_POSTED' });
    if (doc.reversal) throw new ConflictException({ code: 'ADJUSTMENT_ALREADY_REVERSED' });
    if (input.date < doc.date) {
      throw new BadRequestException({ code: 'REVERSAL_BEFORE_ADJUSTMENT' });
    }
    const inventory = await this.inventoryAccount(tx);
    const { baseCurrency: currency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const originals = new Map(
      (
        await tx.stockMove.findMany({
          where: { idempotencyKey: { in: doc.lines.map((l) => `adj:${id}:${l.lineNo}`) } },
          select: { idempotencyKey: true, totalCost: true },
        })
      ).map((m) => [m.idempotencyKey, m.totalCost.abs().toFixed()]),
    );

    let givenIn = '0';
    let givenOut = '0';
    let takenBack = '0';
    let adjustment = '0';
    for (const l of doc.lines) {
      const qty = l.qty.toFixed();
      const cost = originals.get(`adj:${id}:${l.lineNo}`)!;
      const common = {
        itemId: l.itemId,
        warehouseId: doc.warehouseId,
        date: input.date,
        sourceType: 'stock_adjustment_reversal',
        sourceId: id,
        lotCode: l.lotCode ?? undefined,
        idempotencyKey: `adjrev:${id}:${l.lineNo}`,
      };
      if (compare(qty, '0') > 0) {
        givenIn = add(givenIn, cost);
        const r = await this.stock.issue(tx, ctx, { ...common, kind: 'adjustment_out', qty });
        takenBack = add(takenBack, r.totalCost);
      } else {
        givenOut = add(givenOut, cost);
        const r = await this.stock.receive(tx, ctx, {
          ...common,
          kind: 'adjustment_in',
          qty: qty.replace(/^-/, ''),
          totalCost: cost,
          expiryDate: l.expiryDate ?? undefined,
        });
        adjustment = add(adjustment, r.costAdjustment);
      }
    }

    // The same rounded amounts as the original entry, the other way round.
    const inAmt = roundToCurrency(givenIn, currency);
    const outAmt = roundToCurrency(givenOut, currency);
    const description = 'Adjustment reversal';
    const lines: LineInput[] = [];
    if (!isZero(inAmt)) {
      lines.push({ accountId: doc.offsetAccountId, debit: inAmt, description });
      lines.push({ accountId: inventory.id, credit: inAmt, description });
    }
    if (!isZero(outAmt)) {
      lines.push({ accountId: inventory.id, debit: outAmt, description });
      lines.push({ accountId: doc.offsetAccountId, credit: outAmt, description });
    }
    await tagProject(tx, lines, doc.projectId);
    // Added stock may leave at another cost than it came in with.
    const difference = add(sub(roundToCurrency(takenBack, currency), inAmt), adjustment);
    lines.push(...(await this.differenceLines(tx, ctx.tenantId, difference, currency)));
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: doc.branchId,
      sourceType: REVERSAL_DOC,
      sourceId: id,
      memo: input.reason,
      lines,
    });
    await this.returnFromLine(tx, ctx, doc.journalEntryId!, entry.id);
    await tx.stockAdjustmentReversal.create({
      data: {
        ...input,
        tenantId: ctx.tenantId,
        adjustmentId: id,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'inventory.adjustment.reverse',
      entity: 'stock_adjustment',
      entityId: id,
      after: { reason: input.reason, journalNumber: entry.number },
    });
  }

  // ---------- internals ----------

  /** Materials issued to a contract item: stock going out, to an expense account. */
  private async checkIssue(
    tx: TenantTx,
    input: AdjustmentInput,
    projectId: string | null | undefined,
    contractLineId: string | null | undefined,
  ): Promise<void> {
    if (!contractLineId) return;
    const found =
      projectId &&
      (await tx.projectContractLine.count({ where: { id: contractLineId, projectId } }));
    if (!found) throw new BadRequestException({ code: 'CONTRACT_LINE_NOT_FOUND' });
    if (input.kind !== 'adjustment' || input.lines.some((l) => compare(l.qty, '0') > 0)) {
      throw new BadRequestException({ code: 'ISSUE_ONLY_OUT' });
    }
    const account = await tx.account.findUnique({
      where: { id: input.offsetAccountId },
      select: { type: true },
    });
    if (account?.type !== 'expense') {
      throw new BadRequestException({ code: 'ISSUE_NEEDS_EXPENSE_ACCOUNT' });
    }
  }

  private async costToLine(
    tx: TenantTx,
    ctx: StockCtx,
    projectId: string,
    contractLineId: string,
    entryId: string,
  ): Promise<void> {
    // Gone if a change order took the item out: the cost then waits to be put on another.
    if (!(await tx.projectContractLine.count({ where: { id: contractLineId, projectId } }))) return;
    const lines = await tx.journalLine.findMany({
      where: { entryId, debitBase: { gt: 0 }, account: { type: 'expense' } },
      select: { id: true, debitBase: true, costCenterId: true },
    });
    await tx.projectLineCost.createMany({
      data: lines
        .filter((l) => l.costCenterId)
        .map((l) => ({
          tenantId: ctx.tenantId,
          projectId,
          contractLineId,
          journalLineId: l.id,
          amount: l.debitBase,
          createdBy: ctx.userId,
        })),
    });
  }

  /** A reversed issue takes its cost back off whatever items it was put on. */
  private async returnFromLine(
    tx: TenantTx,
    ctx: StockCtx,
    originalId: string,
    reversalId: string,
  ): Promise<void> {
    const original = await tx.journalLine.findMany({
      where: { entryId: originalId },
      select: { id: true, accountId: true, debitBase: true },
    });
    const costs = await tx.projectLineCost.findMany({
      where: { journalLineId: { in: original.map((l) => l.id) } },
    });
    const back = await tx.journalLine.findMany({
      where: { entryId: reversalId },
      select: { id: true, accountId: true, creditBase: true },
    });
    for (const c of costs) {
      const from = original.find((l) => l.id === c.journalLineId)!;
      const to = back.find(
        (l) => l.accountId === from.accountId && l.creditBase.equals(from.debitBase),
      );
      if (!to) continue;
      await tx.projectLineCost.create({
        data: {
          tenantId: ctx.tenantId,
          projectId: c.projectId,
          contractLineId: c.contractLineId,
          journalLineId: to.id,
          amount: c.amount.negated(),
          createdBy: ctx.userId,
        },
      });
    }
  }

  private async inventoryAccount(tx: TenantTx): Promise<{ id: string }> {
    const inventory = await tx.account.findFirst({
      where: { controlKind: 'inventory', isPostable: true, isActive: true },
      select: { id: true },
      orderBy: { code: 'asc' },
    });
    if (!inventory) throw new ConflictException({ code: 'NO_INVENTORY_ACCOUNT' });
    return inventory;
  }

  /**
   * costAdjustmentLines, also for a company without the sales app, which has no sales settings
   * to name the cost account: the chart's own cost of sales account then takes it.
   */
  private async differenceLines(
    tx: TenantTx,
    tenantId: string,
    amount: string,
    currency: string,
  ): Promise<LineInput[]> {
    const value = roundToCurrency(amount, currency);
    if (isZero(value)) return [];
    const description = 'Cost difference on reversal';
    if (await tx.salesSettings.count({ where: { tenantId } })) {
      const lines = await costAdjustmentLines(tx, tenantId, value, currency);
      return lines.map((l) => ({ ...l, description }));
    }
    const { id: cost } = await templateAccount(tx, '5101', 'expense');
    if (!cost) throw new ConflictException({ code: 'SALES_SETTINGS_MISSING' });
    const { id: inventory } = await this.inventoryAccount(tx);
    const more = compare(value, '0') > 0;
    const abs = value.replace(/^-/, '');
    return [
      { accountId: more ? cost : inventory, debit: abs, description },
      { accountId: more ? inventory : cost, credit: abs, description },
    ];
  }

  /** Only a draft that is not waiting for a decision can change. */
  private async editable(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM stock_adjustments WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.stockAdjustment.findUnique({
      where: { id },
      select: { status: true, projectId: true, contractLineId: true },
    });
    if (!doc) throw new NotFoundException({ code: 'ADJUSTMENT_NOT_FOUND' });
    if (doc.status === 'pending_approval') {
      throw new ConflictException({ code: 'AWAITING_APPROVAL' });
    }
    if (doc.status !== 'draft') throw new ConflictException({ code: 'ADJUSTMENT_NOT_DRAFT' });
    return doc;
  }

  /** Checks the document against the company's data; returns the warehouse's branch. */
  private async validate(
    tx: TenantTx,
    input: AdjustmentInput,
    projectId: string | null | undefined,
  ): Promise<string> {
    const wh = await tx.warehouse.findUnique({
      where: { id: input.warehouseId },
      select: { isActive: true, branchId: true },
    });
    if (!wh?.isActive) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });

    const acc = await tx.account.findUnique({
      where: { id: input.offsetAccountId },
      select: { isActive: true, isPostable: true, controlKind: true, type: true },
    });
    if (!acc?.isActive || !acc.isPostable || acc.controlKind) {
      throw new BadRequestException({ code: 'OFFSET_ACCOUNT_INVALID' });
    }
    if (input.kind === 'opening' && acc.type !== 'equity') {
      throw new BadRequestException({ code: 'OPENING_OFFSET_MUST_BE_EQUITY' });
    }
    if (projectId && input.kind === 'opening') {
      throw new BadRequestException({ code: 'PROJECT_NOT_FOR_OPENING' });
    }
    // Only a revenue or expense line reaches the project's figures.
    if (projectId && acc.type !== 'revenue' && acc.type !== 'expense') {
      throw new BadRequestException({ code: 'PROJECT_NEEDS_EXPENSE_ACCOUNT' });
    }

    if (input.lines.length === 0) throw new BadRequestException({ code: 'ADJUSTMENT_NEEDS_LINES' });
    const ids = input.lines.map((l) => l.itemId);
    const keys = new Set(input.lines.map((l) => `${l.itemId} ${l.lotCode ?? ''}`));
    if (keys.size !== input.lines.length) {
      throw new BadRequestException({ code: 'DUPLICATE_ITEM' });
    }
    const items = await tx.item.findMany({
      where: { id: { in: ids } },
      select: { id: true, isActive: true, isStocked: true },
    });
    if (items.length !== new Set(ids).size || items.some((i) => !i.isActive || !i.isStocked)) {
      throw new BadRequestException({ code: 'ITEM_NOT_STOCKABLE' });
    }
    for (const l of input.lines) {
      const sign = compare(l.qty, '0');
      if (sign === 0) throw new BadRequestException({ code: 'QTY_INVALID' });
      if (sign < 0) {
        if (input.kind === 'opening') {
          throw new BadRequestException({ code: 'OPENING_QTY_MUST_BE_POSITIVE' });
        }
        if (l.unitCost !== undefined) {
          throw new BadRequestException({ code: 'COST_NOT_ALLOWED_ON_REMOVAL' });
        }
      } else if (l.unitCost === undefined) {
        throw new BadRequestException({ code: 'COST_REQUIRED' });
      }
    }
    return wh.branchId;
  }

  private async writeLines(
    tx: TenantTx,
    tenantId: string,
    adjustmentId: string,
    lines: AdjustmentLineInput[],
  ): Promise<void> {
    await tx.stockAdjustmentLine.createMany({
      data: lines.map((l, i) => ({
        tenantId,
        adjustmentId,
        lineNo: i + 1,
        itemId: l.itemId,
        qty: l.qty,
        unitCost: l.unitCost ?? null,
        lotCode: l.lotCode ?? null,
        expiryDate: l.expiryDate ?? null,
      })),
    });
  }

  /** What the approval policy sees: stock added at its cost, stock removed at today's average. */
  private async estimate(
    tx: TenantTx,
    tenantId: string,
    warehouseId: string,
    lines: { itemId: string; qty: { toFixed(): string }; unitCost: { toFixed(): string } | null }[],
    currency: string,
  ): Promise<string> {
    let total = '0';
    for (const l of lines) {
      const qty = l.qty.toFixed();
      if (compare(qty, '0') > 0) {
        total = add(total, mul(qty, l.unitCost!.toFixed()));
        continue;
      }
      const bal = await tx.stockBalance.findUnique({
        where: {
          tenantId_itemId_warehouseId: {
            tenantId,
            itemId: l.itemId,
            warehouseId,
          },
        },
        select: { qty: true, value: true },
      });
      if (bal && compare(bal.qty.toFixed(), '0') > 0) {
        const avg = div(bal.value.toFixed(), bal.qty.toFixed(), 10);
        total = add(total, mul(qty.replace(/^-/, ''), avg));
      }
    }
    return roundToCurrency(round(total, 6), currency);
  }

  /** Gapless, like journal numbers: the counter row is locked and rolls back with the transaction. */
  private async nextNumber(
    tx: TenantTx,
    tenantId: string,
    branchId: string,
    branchCode: string,
    kind: 'opening' | 'adjustment',
    year: number,
  ): Promise<string> {
    const prefix = kind === 'opening' ? 'OPN' : 'ADJ';
    await tx.$executeRaw`
      INSERT INTO number_sequences (tenant_id, branch_id, doc_type, fiscal_year, prefix, next_value)
      VALUES (${tenantId}::uuid, ${branchId}::uuid, ${prefix}, ${year}, ${prefix}, 1)
      ON CONFLICT DO NOTHING`;
    const rows = await tx.$queryRaw<{ n: number }[]>`
      UPDATE number_sequences SET next_value = next_value + 1
       WHERE tenant_id = ${tenantId}::uuid AND branch_id = ${branchId}::uuid
         AND doc_type = ${prefix} AND fiscal_year = ${year}
      RETURNING next_value - 1 AS n`;
    return `${prefix}-${branchCode}-${year}-${String(rows[0]!.n).padStart(6, '0')}`;
  }
}
