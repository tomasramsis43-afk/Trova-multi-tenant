import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { controlAccount } from '../sales/posting.js';

export const DISPOSAL_DOC = 'fixed_assets.disposal';

export interface Ctx {
  tenantId: string;
  userId: string;
}

export interface AssetInput {
  categoryId: string;
  branchId: string;
  code: string;
  name: string;
  acquisitionDate: Date;
  cost: string;
  salvageValue: string;
  usefulLifeMonths?: number;
  /** A new purchase: the account that paid or is owed. Writes the acquisition entry. */
  sourceAccountId?: string;
  vatAmount: string;
  /** An asset already in the books: what was depreciated before, and where to carry on. */
  openingAccumulated: string;
  openingMonths: number;
  depreciationStart?: Date;
}

export interface DisposalInput {
  date: Date;
  /** Before tax. */
  proceeds: string;
  vatAmount: string;
  proceedsAccountId?: string;
  gainLossAccountId: string;
  reason: string;
}

export const monthStart = (d: Date, add_ = 0) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + add_, 1));
const monthEnd = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));

/** Register, monthly depreciation and disposal. Depreciation starts the month after purchase. */
@Injectable()
export class FixedAssetsService implements OnModuleInit {
  constructor(
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.onDecided(DISPOSAL_DOC, async (tx, req) => {
      if (req.status === 'approved') {
        await this.postDisposal(tx, { tenantId: req.tenantId, userId: req.requestedBy }, req.docId);
        return;
      }
      const status =
        req.status === 'rejected' ? 'rejected' : req.status === 'cancelled' ? 'cancelled' : null;
      if (status) {
        await tx.assetDisposal.update({
          where: { id: req.docId },
          data: { status },
          select: { id: true },
        });
      }
    });
  }

  /** An account a user may pick: live, postable, not fed by documents, of the wanted type. */
  async checkAccount(tx: TenantTx, id: string, types?: string[]): Promise<void> {
    const a = await tx.account.findUnique({
      where: { id },
      select: { type: true, isActive: true, isPostable: true, controlKind: true },
    });
    if (!a?.isActive || !a.isPostable || a.controlKind || (types && !types.includes(a.type))) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
  }

  async createAsset(tx: TenantTx, ctx: Ctx, input: AssetInput): Promise<{ id: string }> {
    const currency = await this.currency(tx, ctx.tenantId);
    for (const v of [input.cost, input.salvageValue, input.openingAccumulated, input.vatAmount]) {
      this.exact(v, currency);
    }
    if (
      compare(input.cost, '0') <= 0 ||
      compare(add(input.salvageValue, input.openingAccumulated), input.cost) > 0
    ) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const category = await tx.assetCategory.findUnique({ where: { id: input.categoryId } });
    if (!category) throw new BadRequestException({ code: 'CATEGORY_NOT_FOUND' });
    const branch = await tx.branch.findUnique({
      where: { id: input.branchId },
      select: { isActive: true },
    });
    if (!branch?.isActive) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    if (await tx.asset.findFirst({ where: { code: input.code }, select: { id: true } })) {
      throw new ConflictException({ code: 'ASSET_CODE_TAKEN' });
    }
    const opening = !isZero(input.openingAccumulated) || input.openingMonths > 0;
    if (input.sourceAccountId && opening) {
      throw new BadRequestException({ code: 'OPENING_WITH_PURCHASE' });
    }
    if (!input.sourceAccountId && !isZero(input.vatAmount)) {
      throw new BadRequestException({ code: 'VAT_WITHOUT_PURCHASE' });
    }
    const life = input.usefulLifeMonths ?? category.usefulLifeMonths;
    if (
      input.openingMonths >= life &&
      compare(add(input.salvageValue, input.openingAccumulated), input.cost) < 0
    ) {
      throw new BadRequestException({ code: 'OPENING_MONTHS_INVALID' });
    }
    const start = input.depreciationStart
      ? monthStart(input.depreciationStart)
      : monthStart(input.acquisitionDate, 1);
    if (start < monthStart(input.acquisitionDate)) {
      throw new BadRequestException({ code: 'START_BEFORE_ACQUISITION' });
    }

    const id = crypto.randomUUID();
    let journalEntryId: string | null = null;
    if (input.sourceAccountId) {
      await this.checkAccount(tx, input.sourceAccountId);
      const lines: LineInput[] = [{ accountId: category.assetAccountId, debit: input.cost }];
      if (!isZero(input.vatAmount)) {
        lines.push({ accountId: await controlAccount(tx, 'vat_input'), debit: input.vatAmount });
      }
      lines.push({ accountId: input.sourceAccountId, credit: add(input.cost, input.vatAmount) });
      journalEntryId = (
        await this.journal.postSystemEntry(tx, ctx, {
          date: input.acquisitionDate,
          branchId: input.branchId,
          sourceType: 'fixed_assets.acquisition',
          sourceId: id,
          memo: input.name,
          lines,
        })
      ).id;
    }
    await tx.asset.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        categoryId: input.categoryId,
        branchId: input.branchId,
        code: input.code,
        name: input.name,
        acquisitionDate: input.acquisitionDate,
        depreciationStart: start,
        method: category.method,
        usefulLifeMonths: life,
        cost: input.cost,
        salvageValue: input.salvageValue,
        accumulated: input.openingAccumulated,
        monthsDepreciated: input.openingMonths,
        journalEntryId,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'create', id, { code: input.code, cost: input.cost });
    return { id };
  }

  /** Depreciates every asset whose next month is `month`: one entry per branch. */
  async depreciate(tx: TenantTx, ctx: Ctx, month: Date) {
    // One run at a time per company.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'depreciation:' + ctx.tenantId}))`;
    const currency = await this.currency(tx, ctx.tenantId);
    const assets = await tx.asset.findMany({
      where: { status: 'active' },
      orderBy: { code: 'asc' },
    });
    const pending = new Map(
      (
        await tx.assetDisposal.findMany({
          where: { status: 'pending_approval' },
          select: { assetId: true, date: true },
        })
      ).map((d) => [d.assetId, monthStart(d.date)]),
    );
    const due: { asset: (typeof assets)[number]; amount: string }[] = [];
    for (const a of assets) {
      const leaving = pending.get(a.id);
      if (leaving && month >= leaving) continue;
      const remaining = sub(
        sub(a.cost.toFixed(), a.salvageValue.toFixed()),
        a.accumulated.toFixed(),
      );
      if (compare(remaining, '0') <= 0) continue;
      const next = await this.nextMonth(tx, a);
      if (next < month) {
        throw new ConflictException({
          code: 'DEPRECIATION_GAP',
          assetId: a.id,
          month: next.toISOString().slice(0, 7),
        });
      }
      if (next > month) continue;
      const amount = this.monthly(a, remaining, currency);
      if (!isZero(amount)) due.push({ asset: a, amount });
    }
    if (due.length === 0) throw new ConflictException({ code: 'NOTHING_TO_DEPRECIATE' });

    const categories = new Map((await tx.assetCategory.findMany()).map((c) => [c.id, c] as const));
    const runs: { id: string; branchId: string; total: string }[] = [];
    for (const branchId of [...new Set(due.map((d) => d.asset.branchId))].sort()) {
      const mine = due.filter((d) => d.asset.branchId === branchId);
      const sums = new Map<string, { debit: string; credit: string }>();
      const put = (accountId: string, side: 'debit' | 'credit', v: string) => {
        const key = `${side}:${accountId}`;
        const row = sums.get(key) ?? { debit: '0', credit: '0' };
        row[side] = add(row[side], v);
        sums.set(key, row);
      };
      for (const d of mine) {
        const c = categories.get(d.asset.categoryId)!;
        put(c.expenseAccountId, 'debit', d.amount);
        put(c.accumulatedAccountId, 'credit', d.amount);
      }
      const lines: LineInput[] = [...sums].map(([key, v]) => {
        const [side, accountId] = key.split(':') as ['debit' | 'credit', string];
        return { accountId, [side]: v[side] };
      });
      const id = crypto.randomUUID();
      const total = add('0', ...mine.map((d) => d.amount));
      const entry = await this.journal.postSystemEntry(tx, ctx, {
        date: monthEnd(month),
        branchId,
        sourceType: 'fixed_assets.depreciation',
        sourceId: id,
        memo: `Depreciation ${month.toISOString().slice(0, 7)}`,
        lines,
      });
      await tx.depreciationRun.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          branchId,
          month,
          total,
          journalEntryId: entry.id,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
      await tx.depreciationLine.createMany({
        data: mine.map((d) => ({
          tenantId: ctx.tenantId,
          runId: id,
          assetId: d.asset.id,
          month,
          amount: d.amount,
        })),
      });
      for (const d of mine) {
        await tx.asset.update({
          where: { id: d.asset.id },
          data: {
            accumulated: add(d.asset.accumulated.toFixed(), d.amount),
            monthsDepreciated: d.asset.monthsDepreciated + 1,
          },
          select: { id: true },
        });
      }
      await this.audit(tx, ctx, 'depreciate', id, { total, assets: mine.length });
      runs.push({ id, branchId, total });
    }
    return { month: month.toISOString().slice(0, 7), runs };
  }

  async dispose(tx: TenantTx, ctx: Ctx, assetId: string, input: DisposalInput) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'depreciation:' + ctx.tenantId}))`;
    const currency = await this.currency(tx, ctx.tenantId);
    this.exact(input.proceeds, currency);
    this.exact(input.vatAmount, currency);
    const sold = !isZero(add(input.proceeds, input.vatAmount));
    if (sold !== Boolean(input.proceedsAccountId)) {
      throw new BadRequestException({ code: 'PROCEEDS_ACCOUNT_INVALID' });
    }
    if (input.proceedsAccountId) await this.checkAccount(tx, input.proceedsAccountId, ['asset']);
    await this.checkAccount(tx, input.gainLossAccountId, ['revenue', 'expense']);
    const asset = await this.disposable(tx, assetId, input.date);
    const open = await tx.assetDisposal.findFirst({
      where: { assetId, status: { in: ['pending_approval', 'posted'] } },
      select: { id: true },
    });
    if (open) throw new ConflictException({ code: 'DISPOSAL_EXISTS' });

    const doc = await tx.assetDisposal.create({
      data: {
        ...input,
        tenantId: ctx.tenantId,
        assetId,
        status: 'pending_approval',
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: DISPOSAL_DOC,
      docId: doc.id,
      facts: { amount: asset.cost.toFixed(), currency, branchId: asset.branchId },
      requestedBy: ctx.userId,
    });
    if (res.status === 'pending') {
      return { id: doc.id, status: 'pending_approval', requestId: res.requestId };
    }
    await this.postDisposal(tx, ctx, doc.id);
    return { id: doc.id, status: 'posted' };
  }

  private async postDisposal(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'depreciation:' + ctx.tenantId}))`;
    const d = await tx.assetDisposal.findUniqueOrThrow({ where: { id } });
    if (d.status !== 'pending_approval') {
      throw new ConflictException({ code: 'DISPOSAL_NOT_OPEN' });
    }
    const asset = await this.disposable(tx, d.assetId, d.date);
    const category = await tx.assetCategory.findUniqueOrThrow({
      where: { id: asset.categoryId },
    });
    const cost = asset.cost.toFixed();
    const accumulated = asset.accumulated.toFixed();
    const proceeds = d.proceeds.toFixed();
    const vat = d.vatAmount.toFixed();
    const gain = sub(proceeds, sub(cost, accumulated));

    const lines: LineInput[] = [{ accountId: category.assetAccountId, credit: cost }];
    if (!isZero(accumulated)) {
      lines.push({ accountId: category.accumulatedAccountId, debit: accumulated });
    }
    if (d.proceedsAccountId) {
      lines.push({ accountId: d.proceedsAccountId, debit: add(proceeds, vat) });
    }
    if (!isZero(vat)) {
      lines.push({ accountId: await controlAccount(tx, 'vat_output'), credit: vat });
    }
    if (compare(gain, '0') > 0) lines.push({ accountId: d.gainLossAccountId, credit: gain });
    if (compare(gain, '0') < 0) {
      lines.push({ accountId: d.gainLossAccountId, debit: sub('0', gain) });
    }
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: d.date,
      branchId: asset.branchId,
      sourceType: DISPOSAL_DOC,
      sourceId: id,
      memo: d.reason,
      lines,
    });
    await tx.assetDisposal.update({
      where: { id },
      data: { status: 'posted', journalEntryId: entry.id },
      select: { id: true },
    });
    await tx.asset.update({
      where: { id: asset.id },
      data: { status: 'disposed' },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'dispose', asset.id, { proceeds, gain });
  }

  /** Depreciation must be complete up to the month before the disposal, and not past it. */
  private async disposable(tx: TenantTx, assetId: string, date: Date) {
    const a = await tx.asset.findUnique({ where: { id: assetId } });
    if (!a) throw new NotFoundException({ code: 'ASSET_NOT_FOUND' });
    if (a.status !== 'active') throw new ConflictException({ code: 'ASSET_DISPOSED' });
    if (date < a.acquisitionDate) {
      throw new BadRequestException({ code: 'DISPOSAL_BEFORE_ACQUISITION' });
    }
    const month = monthStart(date);
    const later = await tx.depreciationLine.findFirst({
      where: { assetId, month: { gte: month } },
      select: { id: true },
    });
    if (later) throw new ConflictException({ code: 'DEPRECIATED_AFTER_DISPOSAL' });
    const remaining = sub(sub(a.cost.toFixed(), a.salvageValue.toFixed()), a.accumulated.toFixed());
    if (compare(remaining, '0') > 0 && (await this.nextMonth(tx, a)) < month) {
      throw new ConflictException({ code: 'DEPRECIATION_BEHIND' });
    }
    return a;
  }

  private async nextMonth(tx: TenantTx, a: { id: string; depreciationStart: Date }) {
    const last = await tx.depreciationLine.findFirst({
      where: { assetId: a.id },
      orderBy: { month: 'desc' },
      select: { month: true },
    });
    return last ? monthStart(last.month, 1) : a.depreciationStart;
  }

  /**
   * Straight line spreads what is left over the months left. Declining balance takes twice the
   * straight-line rate on book value, never less than straight line. The last month takes the rest.
   */
  private monthly(
    a: {
      method: string;
      cost: { toFixed(): string };
      accumulated: { toFixed(): string };
      usefulLifeMonths: number;
      monthsDepreciated: number;
    },
    remaining: string,
    currency: string,
  ): string {
    const left = a.usefulLifeMonths - a.monthsDepreciated;
    if (left <= 1) return remaining;
    let amount = div(remaining, String(left), 10);
    if (a.method === 'declining_balance') {
      const book = sub(a.cost.toFixed(), a.accumulated.toFixed());
      const declining = div(mul(book, '2'), String(a.usefulLifeMonths), 10);
      if (compare(declining, amount) > 0) amount = declining;
    }
    const rounded = roundToCurrency(amount, currency);
    return compare(rounded, remaining) > 0 ? remaining : rounded;
  }

  private exact(v: string, currency: string): void {
    if (compare(v, roundToCurrency(v, currency)) !== 0) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
  }

  private async currency(tx: TenantTx, tenantId: string): Promise<string> {
    const t = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    return t.baseCurrency;
  }

  private audit(tx: TenantTx, ctx: Ctx, action: string, entityId: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: `fixed_assets.${action}`,
      entity: 'asset',
      entityId,
      after,
    });
  }
}
