import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, currencyDecimals, div, mul, round, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { reversalLines } from '../accounting/reversal-lines.js';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import type { Ctx } from '../restaurant/common.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import {
  audit,
  lockOwner,
  lockSettings,
  ownerFunds,
  requireBranch,
  requireExact,
} from './common.js';

export interface MoneyInput {
  /** Chosen by the caller: sending the same one again moves the money once. */
  requestId: string;
  branchId: string;
  accountId: string;
  date?: string;
  note?: string | null;
}
export interface PayInput extends MoneyInput {
  amount: string;
}
export interface FeeInput extends MoneyInput {
  taxCodeId: string;
  /** The fee before tax the caller was shown: a different one now is refused. */
  expectedFee: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export interface Line {
  date: string;
  kind: 'rent' | 'deposit' | 'payout' | 'expense' | 'fee';
  reversed: boolean;
  text: string;
  /** Positive: owed to the owner. */
  amount: string;
  /** The move that can still be taken back. */
  moveId?: string;
}

/**
 * What the company holds for an owner: rent and kept deposits, less what was paid out, spent for
 * them or charged as fee. Kept per branch, like the money itself.
 */
@Injectable()
export class OwnersService {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
    private readonly journal: JournalService,
  ) {}

  private leasesOf(tx: TenantTx, ownerId: string, branchId: string) {
    return tx.reLease.findMany({
      where: { ownerId, branchId },
      select: { id: true, number: true },
    });
  }

  private async collections(tx: TenantTx, leaseIds: string[]) {
    const rows = await tx.installment.findMany({
      where: { source: 'lease', sourceId: { in: leaseIds } },
      select: { id: true, sourceId: true, seq: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const taken = await tx.reCollection.findMany({
      where: { installmentId: { in: rows.map((r) => r.id) } },
    });
    return taken.map((c) => ({ ...c, installment: byId.get(c.installmentId)! }));
  }

  /** Every change to what is held, oldest first. */
  private async lines(tx: TenantTx, ownerId: string, branchId: string): Promise<Line[]> {
    const leases = await this.leasesOf(tx, ownerId, branchId);
    const number = new Map(leases.map((l) => [l.id, l.number]));
    const ids = leases.map((l) => l.id);
    const collections = await this.collections(tx, ids);
    const deposits = await tx.reDepositMove.findMany({
      where: { leaseId: { in: ids }, kind: 'deduct' },
    });
    const moves = await tx.reOwnerMove.findMany({ where: { ownerId, branchId } });
    const reversals = new Map(
      (
        await tx.journalEntry.findMany({
          where: {
            id: {
              in: [...collections, ...moves].flatMap((r) =>
                r.reversalEntryId ? [r.reversalEntryId] : [],
              ),
            },
          },
          select: { id: true, date: true },
        })
      ).map((e) => [e.id, iso(e.date)]),
    );
    const out: Line[] = [];
    for (const c of collections) {
      const text = `${number.get(c.installment.sourceId)} / ${c.installment.seq}`;
      const amount = c.amount.toFixed();
      out.push({ date: iso(c.date), kind: 'rent', reversed: false, text, amount });
      if (c.reversalEntryId) {
        const date = reversals.get(c.reversalEntryId)!;
        out.push({ date, kind: 'rent', reversed: true, text, amount: sub('0', amount) });
      }
    }
    for (const d of deposits) {
      out.push({
        date: iso(d.date),
        kind: 'deposit',
        reversed: false,
        text: number.get(d.leaseId) ?? '',
        amount: d.amount.toFixed(),
      });
    }
    for (const m of moves) {
      const kind = m.kind as 'payout' | 'expense' | 'fee';
      const amount = sub('0', m.amount.toFixed());
      const open = !m.reversedAt && kind !== 'fee';
      out.push({
        date: iso(m.date),
        kind,
        reversed: false,
        text: m.note ?? '',
        amount,
        ...(open ? { moveId: m.id } : {}),
      });
      if (m.reversalEntryId) {
        const date = reversals.get(m.reversalEntryId)!;
        out.push({ date, kind, reversed: true, text: m.note ?? '', amount: m.amount.toFixed() });
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  private balance(lines: Line[]): string {
    return lines.reduce((sum, l) => add(sum, l.amount), '0');
  }

  /** The fee on rent taken and not yet charged, less the fee on charged rent since taken back. */
  private async unbilled(tx: TenantTx, ownerId: string, branchId: string, upTo: Date) {
    const ids = (await this.leasesOf(tx, ownerId, branchId)).map((l) => l.id);
    const all = await this.collections(tx, ids);
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const decimals = currencyDecimals(baseCurrency);
    const feeOf = (c: (typeof all)[number]) =>
      round(div(mul(c.amount.toFixed(), c.feePercent.toFixed()), '100', 6), decimals);
    const charge = all.filter(
      // A refund's fee is negative and nets off the others.
      (c) => !c.reversedAt && !c.feeMoveId && c.date <= upTo && compare(feeOf(c), '0') !== 0,
    );
    const returnable = all.filter((c) => c.reversedAt && c.feeMoveId && !c.feeReturnedMoveId);
    // A fee already credited in Sales has been given back there.
    const moves = await tx.reOwnerMove.findMany({
      where: { id: { in: returnable.flatMap((c) => c.feeMoveId ?? []) } },
      select: { id: true, invoiceId: true },
    });
    const credited = new Set(
      (
        await tx.salesCreditNote.findMany({
          where: {
            invoiceId: { in: moves.flatMap((m) => m.invoiceId ?? []) },
            status: 'posted',
          },
          select: { invoiceId: true },
        })
      ).map((n) => n.invoiceId),
    );
    const invoiceOf = new Map(moves.map((m) => [m.id, m.invoiceId]));
    const giveBack = returnable.filter((c) => !credited.has(invoiceOf.get(c.feeMoveId!) ?? ''));
    const fee = sub(
      charge.reduce((s, c) => add(s, feeOf(c)), '0'),
      giveBack.reduce((s, c) => add(s, feeOf(c)), '0'),
    );
    return { fee, charge: charge.map((c) => c.id), giveBack: giveBack.map((c) => c.id) };
  }

  private requireScope(scope: BranchScope, branchId: string): void {
    if (!inBranchScope(scope, branchId)) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
  }

  async statement(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    ownerId: string,
    q: { branchId: string; from?: string; to?: string },
  ) {
    requireBranch(scope, q.branchId, 'BRANCH_NOT_FOUND');
    const owner = await tx.reOwner.findUnique({ where: { id: ownerId } });
    if (!owner) throw new NotFoundException({ code: 'OWNER_NOT_FOUND' });
    const to = q.to ?? (await companyDay(tx, ctx.tenantId));
    const all = await this.lines(tx, ownerId, q.branchId);
    const before = q.from ? all.filter((l) => l.date < q.from!) : [];
    const lines = all.filter((l) => (!q.from || l.date >= q.from) && l.date <= to);
    const opening = this.balance(before);
    return {
      owner: { id: owner.id, name: owner.name, phone: owner.phone },
      opening,
      lines,
      closing: add(opening, this.balance(lines)),
      /** As of now, whatever the dates asked for. */
      available: this.balance(all),
      feeDue: (
        await this.unbilled(tx, ownerId, q.branchId, toDate(await companyDay(tx, ctx.tenantId)))
      ).fee,
    };
  }

  private async account(tx: TenantTx, branchId: string, accountId: string) {
    const accounts = await receivingAccounts(
      tx,
      { kind: 'branches', ids: new Set([branchId]) },
      accountId,
    );
    if (!accounts.some((a) => a.isActive)) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
  }

  /** The earlier answer for a request sent twice; other money under the same id is refused. */
  private async earlier(
    tx: TenantTx,
    ownerId: string,
    kind: string,
    input: MoneyInput,
    amount?: string,
  ) {
    const m = await tx.reOwnerMove.findUnique({ where: { id: input.requestId } });
    if (!m) return null;
    if (
      m.ownerId !== ownerId ||
      m.kind !== kind ||
      m.branchId !== input.branchId ||
      (amount !== undefined && compare(m.amount.toFixed(), amount) !== 0)
    ) {
      throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    }
    return { id: m.id };
  }

  private async record(
    tx: TenantTx,
    ctx: Ctx,
    ownerId: string,
    kind: 'payout' | 'expense' | 'fee',
    input: MoneyInput,
    amount: string,
    date: Date,
    memo: string,
    invoiceId: string | null,
  ) {
    const funds = await ownerFunds(tx, ctx.tenantId);
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date,
      branchId: input.branchId,
      sourceType: `realestate.owner_${kind}`,
      sourceId: input.requestId,
      memo,
      lines: [
        { accountId: funds, debit: amount },
        { accountId: input.accountId, credit: amount },
      ],
    });
    await tx.reOwnerMove.create({
      data: {
        id: input.requestId,
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        ownerId,
        kind,
        accountId: input.accountId,
        date,
        amount,
        journalEntryId: entry.id,
        invoiceId,
        note: input.note ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, `owner.${kind}`, 're_owner', ownerId, { amount });
    return { id: input.requestId };
  }

  /** Money handed to the owner, or spent for them out of the company's cash. */
  async pay(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    ownerId: string,
    kind: 'payout' | 'expense',
    input: PayInput,
  ) {
    this.requireScope(scope, input.branchId);
    const owner = await lockOwner(tx, ownerId);
    const again = await this.earlier(tx, ownerId, kind, input, input.amount);
    if (again) return again;
    await this.account(tx, input.branchId, input.accountId);
    await requireExact(tx, input.amount);
    // An expense may be more than is held: the owner then owes it. A payout may not.
    if (kind === 'payout') {
      const available = this.balance(await this.lines(tx, ownerId, input.branchId));
      if (compare(input.amount, available) > 0) {
        throw new ConflictException({ code: 'OWNER_FUNDS_SHORT', available });
      }
    }
    const date = toDate(input.date ?? (await companyDay(tx, ctx.tenantId)));
    const memo =
      kind === 'payout' ? `سداد مستحقات المالك ${owner.name}` : `مصروف لحساب المالك ${owner.name}`;
    return this.record(tx, ctx, ownerId, kind, input, input.amount, date, memo, null);
  }

  /** The owner as a customer, so that the fee has a proper tax invoice. */
  private async customer(
    tx: TenantTx,
    ctx: Ctx,
    owner: { id: string; name: string; phone: string | null; customerId: string | null },
  ): Promise<string> {
    if (owner.customerId) return owner.customerId;
    // Two owners' first fees queue here, so they cannot pick the same code.
    await lockSettings(tx, ctx.tenantId);
    let n = 1;
    while (await tx.customer.count({ where: { code: `OWNER-${n}` } })) n++;
    const c = await tx.customer.create({
      data: {
        tenantId: ctx.tenantId,
        code: `OWNER-${n}`,
        nameAr: owner.name,
        nameEn: owner.name,
        phone: owner.phone,
      },
      select: { id: true },
    });
    await tx.reOwner.update({
      where: { id: owner.id },
      data: { customerId: c.id },
      select: { id: true },
    });
    return c.id;
  }

  private async feeItem(tx: TenantTx, ctx: Ctx): Promise<string> {
    const s = await lockSettings(tx, ctx.tenantId);
    if (s.feeItemId) return s.feeItemId;
    let sku = 'MGMT-FEE';
    for (let n = 2; await tx.item.count({ where: { sku } }); n++) sku = `MGMT-FEE-${n}`;
    const item = await tx.item.create({
      data: {
        tenantId: ctx.tenantId,
        sku,
        nameAr: 'أتعاب إدارة عقار',
        nameEn: 'Property management fee',
        baseUnit: 'خدمة',
        isStocked: false,
      },
      select: { id: true },
    });
    await tx.reSettings.update({
      where: { tenantId: ctx.tenantId },
      data: { feeItemId: item.id },
      select: { tenantId: true },
    });
    return item.id;
  }

  /**
   * Bills the management fee on the rent taken so far and settles it from what is held: a tax
   * invoice to the owner, its receipt into the cash account, and the same sum leaving that account
   * for the owner's funds, so the cash itself does not move.
   */
  async chargeFee(tx: TenantTx, ctx: Ctx, scope: BranchScope, ownerId: string, input: FeeInput) {
    this.requireScope(scope, input.branchId);
    const owner = await lockOwner(tx, ownerId);
    const again = await this.earlier(tx, ownerId, 'fee', input);
    if (again) return again;
    await this.account(tx, input.branchId, input.accountId);
    const date = toDate(input.date ?? (await companyDay(tx, ctx.tenantId)));
    const { fee, charge, giveBack } = await this.unbilled(tx, ownerId, input.branchId, date);
    if (compare(fee, '0') <= 0) throw new ConflictException({ code: 'NO_FEE_DUE' });
    if (compare(fee, input.expectedFee) !== 0) {
      throw new ConflictException({ code: 'FEE_CHANGED', fee });
    }
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: input.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'WAREHOUSE_NOT_FOUND' });
    const customerId = await this.customer(tx, ctx, owner);
    const desk: BranchScope = { kind: 'branches', ids: new Set([input.branchId]) };
    const doc = await this.invoices.createDraft(tx, ctx, desk, {
      customerId,
      warehouseId: warehouse.id,
      date,
      memo: `أتعاب إدارة، ${owner.name}`,
      lines: [
        {
          itemId: await this.feeItem(tx, ctx),
          qty: '1',
          unitPrice: fee,
          taxCodeId: input.taxCodeId,
          description: 'أتعاب إدارة على الإيجار المحصل',
        },
      ],
    });
    const { total } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: doc.id },
      select: { total: true },
    });
    const amount = total.toFixed();
    // Never out of what is held for other owners.
    const available = this.balance(await this.lines(tx, ownerId, input.branchId));
    if (compare(amount, available) > 0) {
      throw new ConflictException({ code: 'OWNER_FUNDS_SHORT', available });
    }
    const posted = await this.invoices.postOrSubmit(tx, ctx, desk, doc.id, amount);
    if (posted.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NEEDS_APPROVAL' });
    await this.receipts.create(tx, ctx, desk, {
      requestId: input.requestId,
      customerId,
      branchId: input.branchId,
      accountId: input.accountId,
      date,
      amount,
      reference: owner.name,
      allocations: [{ invoiceId: doc.id, amount }],
    });
    await tx.reCollection.updateMany({
      where: { id: { in: charge } },
      data: { feeMoveId: input.requestId },
    });
    await tx.reCollection.updateMany({
      where: { id: { in: giveBack } },
      data: { feeReturnedMoveId: input.requestId },
    });
    return this.record(
      tx,
      ctx,
      ownerId,
      'fee',
      input,
      amount,
      date,
      `خصم أتعاب الإدارة من أمانات ${owner.name}`,
      doc.id,
    );
  }

  async reverseMove(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string) {
    const first = await tx.reOwnerMove.findUnique({ where: { id }, select: { ownerId: true } });
    if (!first) throw new NotFoundException({ code: 'OWNER_MOVE_NOT_FOUND' });
    await lockOwner(tx, first.ownerId);
    const m = await tx.reOwnerMove.findUniqueOrThrow({ where: { id } });
    requireBranch(scope, m.branchId, 'OWNER_MOVE_NOT_FOUND');
    // The fee has an invoice and a receipt behind it: it is credited in Sales.
    if (m.kind === 'fee') throw new ConflictException({ code: 'FEE_NOT_REVERSIBLE' });
    if (m.reversedAt) throw new ConflictException({ code: 'MOVE_REVERSED' });
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: toDate(await companyDay(tx, ctx.tenantId)),
      branchId: m.branchId,
      sourceType: 'realestate.owner_reversal',
      sourceId: id,
      lines: await reversalLines(tx, ctx.tenantId, m.journalEntryId, 'Owner payment reversal'),
    });
    await tx.reOwnerMove.update({
      where: { id },
      data: { reversedAt: new Date(), reversalEntryId: entry.id },
      select: { id: true },
    });
    await audit(tx, ctx, 'owner.reverse', 're_owner', m.ownerId, {});
  }
}
