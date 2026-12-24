import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { fmt } from '../accounting/dates.js';
import { writeAudit } from '../common/audit.js';
import { controlAccount } from '../sales/posting.js';

type Asset = Prisma.AssetGetPayload<object>;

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

export interface CategoryInput {
  code: string;
  nameAr: string;
  nameEn: string;
  method: 'straight_line' | 'declining_balance';
  usefulLifeMonths: number;
  assetAccountId: string;
  accumulatedAccountId: string;
  expenseAccountId: string;
}

export interface AssetEdit {
  categoryId?: string;
  branchId?: string;
  code?: string;
  name?: string;
  acquisitionDate?: Date;
  cost?: string;
  salvageValue?: string;
  usefulLifeMonths?: number;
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

  /** Assets keep the method and life they were registered with, so only new ones follow a change. */
  async updateCategory(tx: TenantTx, ctx: Ctx, id: string, input: CategoryInput): Promise<void> {
    await this.lock(tx, ctx);
    // Waits for an asset being registered under the category, so the count below sees it.
    await tx.$executeRaw`SELECT 1 FROM asset_categories WHERE id = ${id}::uuid FOR UPDATE`;
    const old = await tx.assetCategory.findUnique({
      where: { id },
      omit: { id: true, tenantId: true },
    });
    if (!old) throw new NotFoundException({ code: 'CATEGORY_NOT_FOUND' });
    const moved =
      input.assetAccountId !== old.assetAccountId ||
      input.accumulatedAccountId !== old.accumulatedAccountId;
    // The assets' cost and depreciation already sit in these two accounts.
    if (moved && (await tx.asset.findFirst({ where: { categoryId: id }, select: { id: true } }))) {
      throw new ConflictException({ code: 'CATEGORY_IN_USE' });
    }
    // An account closed since may stay; a new choice must be valid.
    if (input.assetAccountId !== old.assetAccountId) {
      await this.checkAccount(tx, input.assetAccountId, ['asset']);
    }
    if (input.accumulatedAccountId !== old.accumulatedAccountId) {
      await this.checkAccount(tx, input.accumulatedAccountId, ['asset']);
    }
    if (input.expenseAccountId !== old.expenseAccountId) {
      await this.checkAccount(tx, input.expenseAccountId, ['expense']);
    }
    const taken = await tx.assetCategory.findFirst({
      where: { code: input.code, id: { not: id } },
      select: { id: true },
    });
    if (taken) throw new ConflictException({ code: 'CATEGORY_CODE_TAKEN' });
    await tx.assetCategory.update({ where: { id }, data: { ...input }, select: { id: true } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'fixed_assets.category_update',
      entity: 'asset_category',
      entityId: id,
      before: old,
      after: { ...input },
    });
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
    // Held until the entry is written, so the category's accounts cannot change in between.
    await tx.$executeRaw`
      SELECT 1 FROM asset_categories WHERE id = ${input.categoryId}::uuid FOR SHARE`;
    const category = await tx.assetCategory.findUnique({ where: { id: input.categoryId } });
    if (!category) throw new BadRequestException({ code: 'CATEGORY_NOT_FOUND' });
    const branch = await tx.branch.findUnique({
      where: { id: input.branchId },
      select: { isActive: true },
    });
    if (!branch?.isActive) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    if (
      await tx.asset.findFirst({
        where: { code: input.code, status: { not: 'reversed' } },
        select: { id: true },
      })
    ) {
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
  async depreciate(tx: TenantTx, ctx: Ctx, month: Date, scheduled = false) {
    await this.lock(tx, ctx);
    const currency = await this.currency(tx, ctx.tenantId);
    const due: { asset: Asset; amount: string }[] = [];
    for (const { asset, remaining, next } of await this.unfinished(tx)) {
      if (next < month) {
        throw new ConflictException({
          code: 'DEPRECIATION_GAP',
          assetId: asset.id,
          month: fmt(next).slice(0, 7),
        });
      }
      if (next > month) continue;
      due.push({ asset, amount: this.monthly(asset, remaining, currency) });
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
          scheduled,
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
      await this.audit(tx, ctx, 'depreciate', id, { total, assets: mine.length, scheduled });
      runs.push({ id, branchId, total });
    }
    return { month: month.toISOString().slice(0, 7), runs };
  }

  /** The oldest month still to depreciate, if any asset has one. */
  async oldestDue(tx: TenantTx): Promise<Date | null> {
    const months = (await this.unfinished(tx)).map((u) => u.next.getTime());
    return months.length ? new Date(months.reduce((a, b) => Math.min(a, b))) : null;
  }

  /**
   * Undoes one branch's run on its own date, so the month can be run again. A later date would
   * leave a month that can never be posted: its period would be closed.
   */
  async reverseRun(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await this.lock(tx, ctx);
    const run = await tx.depreciationRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException({ code: 'RUN_NOT_FOUND' });
    if (run.reversedAt) throw new ConflictException({ code: 'RUN_REVERSED' });
    const lines = await tx.depreciationLine.findMany({ where: { runId: id } });
    const assetIds = lines.map((l) => l.assetId);
    const assets = new Map(
      (await tx.asset.findMany({ where: { id: { in: assetIds } } })).map((a) => [a.id, a]),
    );
    const gone = [...assets.values()].find((a) => a.status !== 'active');
    if (gone) throw new ConflictException({ code: 'RUN_ASSET_DISPOSED', asset: gone.code });
    const leaving = await tx.assetDisposal.findFirst({
      where: { assetId: { in: assetIds }, status: 'pending_approval' },
      select: { assetId: true },
    });
    if (leaving) {
      const asset = assets.get(leaving.assetId)!.code;
      throw new ConflictException({ code: 'RUN_DISPOSAL_PENDING', asset });
    }
    const later = await tx.depreciationLine.findFirst({
      where: { assetId: { in: assetIds }, month: { gt: run.month }, reversed: false },
      orderBy: { month: 'desc' },
      select: { month: true },
    });
    if (later) {
      throw new ConflictException({
        code: 'LATER_DEPRECIATION',
        month: fmt(later.month).slice(0, 7),
      });
    }
    const reversalEntryId = await this.mirror(
      tx,
      ctx,
      run.journalEntryId,
      'fixed_assets.depreciation_reversal',
      id,
      reason,
    );
    await tx.depreciationRun.update({
      where: { id },
      data: {
        reversalEntryId,
        reversalReason: reason,
        reversedBy: ctx.userId,
        reversedAt: new Date(),
      },
      select: { id: true },
    });
    await tx.depreciationLine.updateMany({ where: { runId: id }, data: { reversed: true } });
    for (const l of lines) {
      const a = assets.get(l.assetId)!;
      await tx.asset.update({
        where: { id: a.id },
        data: {
          accumulated: sub(a.accumulated.toFixed(), l.amount.toFixed()),
          monthsDepreciated: a.monthsDepreciated - 1,
        },
        select: { id: true },
      });
    }
    await this.audit(tx, ctx, 'depreciation_reverse', id, { reason, total: run.total.toFixed() });
  }

  /** The asset comes back as it was. Dated like the disposal, for the same reason as a run. */
  async reverseDisposal(tx: TenantTx, ctx: Ctx, assetId: string, reason: string): Promise<void> {
    await this.lock(tx, ctx);
    const asset = await tx.asset.findUnique({ where: { id: assetId }, select: { id: true } });
    if (!asset) throw new NotFoundException({ code: 'ASSET_NOT_FOUND' });
    const d = await tx.assetDisposal.findFirst({ where: { assetId, status: 'posted' } });
    if (!d) throw new ConflictException({ code: 'NOT_DISPOSED' });
    const reversalEntryId = await this.mirror(
      tx,
      ctx,
      d.journalEntryId!,
      'fixed_assets.disposal_reversal',
      d.id,
      reason,
    );
    await tx.assetDisposal.update({
      where: { id: d.id },
      data: {
        status: 'reversed',
        reversalEntryId,
        reversalReason: reason,
        reversedBy: ctx.userId,
        reversedAt: new Date(),
      },
      select: { id: true },
    });
    await tx.asset.update({
      where: { id: assetId },
      data: { status: 'active' },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'disposal_reverse', assetId, { reason });
  }

  /**
   * Corrects a registered asset. Name and code always change. The figures change only while
   * nothing was depreciated, and what the purchase entry says only while there is no entry:
   * reverse it and register again.
   */
  async updateAsset(tx: TenantTx, ctx: Ctx, id: string, input: AssetEdit): Promise<void> {
    await this.lock(tx, ctx);
    const old = await this.editable(tx, id);
    const same = {
      categoryId: old.categoryId,
      branchId: old.branchId,
      code: old.code,
      name: old.name,
      acquisitionDate: old.acquisitionDate,
      cost: old.cost.toFixed(),
      salvageValue: old.salvageValue.toFixed(),
      usefulLifeMonths: old.usefulLifeMonths,
      depreciationStart: old.depreciationStart,
    };
    const next = { ...same, ...input };
    const changed = (Object.keys(same) as (keyof typeof same)[]).filter((k) => {
      if (k === 'cost' || k === 'salvageValue') return compare(next[k], same[k]) !== 0;
      if (k === 'acquisitionDate' || k === 'depreciationStart') {
        return fmt(next[k]) !== fmt(same[k]);
      }
      return next[k] !== same[k];
    });
    if (changed.length === 0) return;
    const figures = changed.filter((k) => k !== 'name' && k !== 'code');
    if (figures.length) {
      if (await tx.depreciationLine.count({ where: { assetId: id, reversed: false } })) {
        throw new ConflictException({ code: 'ASSET_DEPRECIATED' });
      }
      const posted = ['cost', 'acquisitionDate', 'categoryId', 'branchId'];
      if (old.journalEntryId && figures.some((k) => posted.includes(k))) {
        throw new ConflictException({ code: 'ASSET_HAS_PURCHASE' });
      }
    }
    const currency = await this.currency(tx, ctx.tenantId);
    this.exact(next.cost, currency);
    this.exact(next.salvageValue, currency);
    const accumulated = old.accumulated.toFixed();
    if (
      compare(next.cost, '0') <= 0 ||
      compare(add(next.salvageValue, accumulated), next.cost) > 0
    ) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    if (
      old.monthsDepreciated >= next.usefulLifeMonths &&
      compare(add(next.salvageValue, accumulated), next.cost) < 0
    ) {
      throw new BadRequestException({ code: 'OPENING_MONTHS_INVALID' });
    }
    const start = monthStart(next.depreciationStart);
    if (start < monthStart(next.acquisitionDate)) {
      throw new BadRequestException({ code: 'START_BEFORE_ACQUISITION' });
    }
    if (changed.includes('code')) {
      const taken = await tx.asset.findFirst({
        where: { code: next.code, status: { not: 'reversed' }, id: { not: id } },
        select: { id: true },
      });
      if (taken) throw new ConflictException({ code: 'ASSET_CODE_TAKEN' });
    }
    let method = old.method;
    if (changed.includes('categoryId')) {
      const category = await tx.assetCategory.findUnique({ where: { id: next.categoryId } });
      if (!category) throw new BadRequestException({ code: 'CATEGORY_NOT_FOUND' });
      method = category.method;
    }
    if (changed.includes('branchId')) {
      const branch = await tx.branch.findUnique({
        where: { id: next.branchId },
        select: { isActive: true },
      });
      if (!branch?.isActive) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    }
    await tx.asset.update({
      where: { id },
      data: { ...next, depreciationStart: start, method },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'update', id, { code: next.code, fields: changed });
  }

  /** The purchase was entered by mistake: its entry is undone and the asset leaves the register. */
  async reversePurchase(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await this.lock(tx, ctx);
    const asset = await this.editable(tx, id);
    if (!asset.journalEntryId) throw new ConflictException({ code: 'ASSET_NO_PURCHASE' });
    if (await tx.depreciationLine.count({ where: { assetId: id, reversed: false } })) {
      throw new ConflictException({ code: 'ASSET_DEPRECIATED' });
    }
    const reversalEntryId = await this.mirror(
      tx,
      ctx,
      asset.journalEntryId,
      'fixed_assets.acquisition_reversal',
      id,
      reason,
    );
    await tx.asset.update({
      where: { id },
      data: { status: 'reversed', reversalEntryId, reversalReason: reason },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'acquisition_reverse', id, { reason, cost: asset.cost.toFixed() });
  }

  private async editable(tx: TenantTx, id: string) {
    const a = await tx.asset.findUnique({ where: { id } });
    if (!a) throw new NotFoundException({ code: 'ASSET_NOT_FOUND' });
    if (a.status !== 'active') {
      const code = a.status === 'reversed' ? 'ASSET_REVERSED' : 'ASSET_DISPOSED';
      throw new ConflictException({ code });
    }
    if (await tx.assetDisposal.count({ where: { assetId: id, status: 'pending_approval' } })) {
      throw new ConflictException({ code: 'DISPOSAL_EXISTS' });
    }
    return a;
  }

  async dispose(tx: TenantTx, ctx: Ctx, assetId: string, input: DisposalInput) {
    await this.lock(tx, ctx);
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
    await this.lock(tx, ctx);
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
    if (a.status !== 'active') {
      const code = a.status === 'reversed' ? 'ASSET_REVERSED' : 'ASSET_DISPOSED';
      throw new ConflictException({ code });
    }
    if (date < a.acquisitionDate) {
      throw new BadRequestException({ code: 'DISPOSAL_BEFORE_ACQUISITION' });
    }
    const month = monthStart(date);
    const later = await tx.depreciationLine.findFirst({
      where: { assetId, month: { gte: month }, reversed: false },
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
      where: { assetId: a.id, reversed: false },
      orderBy: { month: 'desc' },
      select: { month: true },
    });
    return last ? monthStart(last.month, 1) : a.depreciationStart;
  }

  /** Assets with value left to depreciate, and the month each is waiting for. */
  private async unfinished(tx: TenantTx) {
    const assets = await tx.asset.findMany({
      where: { status: 'active' },
      orderBy: { code: 'asc' },
    });
    const last = new Map(
      (
        await tx.depreciationLine.groupBy({
          by: ['assetId'],
          where: { reversed: false },
          _max: { month: true },
        })
      ).map((l) => [l.assetId, l._max.month!]),
    );
    const leaving = new Map(
      (
        await tx.assetDisposal.findMany({
          where: { status: 'pending_approval' },
          select: { assetId: true, date: true },
        })
      ).map((d) => [d.assetId, monthStart(d.date)]),
    );
    return assets.flatMap((asset) => {
      const remaining = sub(
        sub(asset.cost.toFixed(), asset.salvageValue.toFixed()),
        asset.accumulated.toFixed(),
      );
      if (compare(remaining, '0') <= 0) return [];
      const done = last.get(asset.id);
      const next = done ? monthStart(done, 1) : asset.depreciationStart;
      // Not depreciated from the month it is to leave in.
      const out = leaving.get(asset.id);
      return out && next >= out ? [] : [{ asset, remaining, next }];
    });
  }

  /** Posts the opposite of an entry, on the same day and accounts. */
  private async mirror(
    tx: TenantTx,
    ctx: Ctx,
    entryId: string,
    sourceType: string,
    sourceId: string,
    reason: string,
  ): Promise<string> {
    const e = await tx.journalEntry.findUniqueOrThrow({
      where: { id: entryId },
      select: { date: true, branchId: true, lines: { orderBy: { lineNo: 'asc' } } },
    });
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: e.date,
      branchId: e.branchId,
      sourceType,
      sourceId,
      memo: reason,
      lines: e.lines.map((l) => ({
        accountId: l.accountId,
        debit: l.credit.toFixed(),
        credit: l.debit.toFixed(),
        currency: l.currency,
        fxRate: l.fxRate.toFixed(),
      })),
    });
    return entry.id;
  }

  /** One depreciation, disposal or reversal at a time per company. */
  private async lock(tx: TenantTx, ctx: Ctx): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'depreciation:' + ctx.tenantId}))`;
  }

  /**
   * Straight line spreads what is left over the months left. Declining balance takes twice the
   * straight-line rate on book value, never less than straight line. The last month takes the rest,
   * and so does a month whose share rounds to nothing: skipping it would block the ones after.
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
    return isZero(rounded) || compare(rounded, remaining) > 0 ? remaining : rounded;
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
