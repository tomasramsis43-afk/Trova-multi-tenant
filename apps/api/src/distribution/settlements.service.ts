import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';
import { JournalService } from '../accounting/journal.service.js';
import { COMPANY_SCOPE } from '../authz/branch-scope.js';
import { offsetAccounts } from '../inventory/offset-accounts.js';
import { StockCountService } from '../inventory/stock-count.service.js';
import { receivingAccounts } from '../sales/receipt.service.js';
import { audit, companyDay, isDuplicate, type Ctx } from './common.js';
import { LoadsService } from './loads.service.js';
import { VisitsService } from './visits.service.js';

export interface SettlementInput {
  /** Chosen by the screen: saving twice settles once. */
  id: string;
  repId: string;
  cashReceived: string;
  /** The day being settled: today, or one of the last few. */
  date?: string;
  accountId?: string;
  /** What is on the van, item by item and lot by lot. Left out, the van is not counted. */
  counts?: { itemId: string; lotCode?: string; qty: string }[];
  /** Where a count difference is booked; needed only when there is one. */
  offsetAccountId?: string;
  note?: string;
}

export interface Difference {
  itemId: string;
  name: string;
  lotCode: string | null;
  book: string;
  counted: string;
}

/** The day's figures as saved with a settlement, without the request kept beside them. */
function figuresOf(summary: unknown) {
  const s = summary as Record<string, string | number>;
  return {
    planned: s.planned ?? 0,
    visited: s.visited ?? 0,
    salesCount: s.salesCount ?? 0,
    salesTotal: s.salesTotal ?? '0',
    returnsTotal: s.returnsTotal ?? '0',
    collected: s.collected ?? '0',
  };
}

/** The end of a rep's day: what they did, the cash they hand over and what is left on the van. */
@Injectable()
export class SettlementsService {
  constructor(
    private readonly journal: JournalService,
    private readonly stockCounts: StockCountService,
    private readonly loads: LoadsService,
    private readonly visits: VisitsService,
  ) {}

  private async rep(tx: TenantTx, repId: string) {
    const rep = await tx.distRep.findUnique({ where: { id: repId } });
    if (!rep) throw new NotFoundException({ code: 'REP_NOT_FOUND' });
    return rep;
  }

  /** What the books say the rep still holds in cash. */
  private async custody(tx: TenantTx, accountId: string | null): Promise<string> {
    if (!accountId) return '0';
    const sum = await tx.journalLine.aggregate({
      where: { accountId, entry: { status: { not: 'draft' } } },
      _sum: { debitBase: true, creditBase: true },
    });
    return sub(sum._sum.debitBase?.toFixed() ?? '0', sum._sum.creditBase?.toFixed() ?? '0');
  }

  private async vanStock(tx: TenantTx, repId: string, warehouseId: string) {
    const lines = [];
    for (const s of await this.loads.stock(tx, repId)) {
      if (s.tracking === 'none') {
        lines.push({ itemId: s.itemId, name: s.name, unit: s.unit, lotCode: null, qty: s.qty });
        continue;
      }
      for (const lot of await this.loads.lots(tx, warehouseId, s.itemId)) {
        lines.push({
          itemId: s.itemId,
          name: s.name,
          unit: s.unit,
          lotCode: lot.lotCode,
          qty: lot.qty,
        });
      }
    }
    return lines;
  }

  /** The figures of one day. Documents are read by their date, not by when they arrived. */
  private async figures(tx: TenantTx, repId: string, warehouseId: string, date: string) {
    const day = new Date(date);
    const rep = await this.rep(tx, repId);
    const invoices = await tx.salesInvoice.findMany({
      where: { warehouseId, date: day, status: 'posted' },
      select: { id: true, total: true },
    });
    const returns = await tx.salesCreditNote.findMany({
      where: { warehouseId, date: day, status: 'posted' },
      select: { total: true },
    });
    const receipts = rep.cashAccountId
      ? await tx.salesReceipt.findMany({
          where: { accountId: rep.cashAccountId, date: day, reversal: { is: null } },
          select: { amount: true },
        })
      : [];
    const total = (rows: { total: { toFixed(): string } }[]) =>
      add('0', ...rows.map((r) => r.total.toFixed()));
    const mine = (await this.visits.summary(tx, date)).find((r) => r.id === repId);
    return {
      planned: mine?.planned ?? 0,
      visited: mine?.visited ?? 0,
      salesCount: invoices.length,
      salesTotal: total(invoices),
      returnsTotal: total(returns),
      collected: add('0', ...receipts.map((r) => r.amount.toFixed())),
      waiting: await tx.distRepOp.count({ where: { repId, status: 'refused' } }),
    };
  }

  /** A rep may be settled the next morning: a date up to a week back is taken. */
  private async settledDate(tx: TenantTx, tenantId: string, wanted?: string) {
    const today = await companyDay(tx, tenantId);
    if (!wanted) return today;
    const age = (Date.parse(today) - Date.parse(wanted)) / 86_400_000;
    if (!(age >= 0 && age <= 7)) throw new BadRequestException({ code: 'DATE_INVALID' });
    return wanted;
  }

  async day(tx: TenantTx, tenantId: string, repId: string, wanted?: string) {
    const rep = await this.rep(tx, repId);
    const date = await this.settledDate(tx, tenantId, wanted);
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const history = await tx.distSettlement.findMany({
      where: { repId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    const names = (a: { id: string; code: string; nameAr: string; isActive: boolean }[]) =>
      a.filter((x) => x.isActive).map((x) => ({ id: x.id, code: x.code, name: x.nameAr }));
    const custodyAccounts = new Set(
      (await tx.distRep.findMany({ select: { cashAccountId: true } })).flatMap(
        (r) => r.cashAccountId ?? [],
      ),
    );
    return {
      date,
      ...(await this.figures(tx, repId, rep.vanWarehouseId, date)),
      cashExpected: await this.custody(tx, rep.cashAccountId),
      stock: await this.vanStock(tx, repId, rep.vanWarehouseId),
      // Money is handed over to the company, not to another rep.
      accounts: names(
        (await receivingAccounts(tx, COMPANY_SCOPE)).filter(
          (a) => !a.currency || a.currency === baseCurrency,
        ),
      ).filter((a) => !custodyAccounts.has(a.id)),
      offsetAccounts: names(await offsetAccounts(tx, COMPANY_SCOPE)),
      history: history.map((s) => ({
        id: s.id,
        date: s.date.toISOString().slice(0, 10),
        cashExpected: s.cashExpected.toFixed(),
        cashReceived: s.cashReceived.toFixed(),
        differences: s.differences as unknown as Difference[],
        note: s.note,
        figures: figuresOf(s.summary),
      })),
    };
  }

  async settle(tx: TenantTx, ctx: Ctx, input: SettlementInput) {
    // Two settlements of one rep take turns, so the same cash is not handed over twice.
    await tx.$executeRaw`SELECT 1 FROM dist_reps WHERE id = ${input.repId}::uuid FOR UPDATE`;
    const earlier = await tx.distSettlement.findFirst({ where: { id: input.id } });
    // The whole request is kept: a repeat with anything changed is not a repeat.
    const request = JSON.stringify([
      input.repId,
      input.date ?? null,
      input.cashReceived,
      input.accountId ?? null,
      (input.counts ?? null)?.map((c) => [c.itemId, c.lotCode ?? null, c.qty]) ?? null,
      input.offsetAccountId ?? null,
      input.note ?? null,
    ]);
    if (earlier) {
      if ((earlier.summary as { request?: string }).request !== request) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id };
    }
    const rep = await this.rep(tx, input.repId);
    const date = await this.settledDate(tx, ctx.tenantId, input.date);
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    if (compare(input.cashReceived, roundToCurrency(input.cashReceived, baseCurrency)) !== 0) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const expected = await this.custody(tx, rep.cashAccountId);
    let journalEntryId: string | null = null;
    if (compare(input.cashReceived, '0') > 0) {
      // More than the books hold means a sale or a collection is missing: record that first.
      if (compare(input.cashReceived, expected) > 0) {
        throw new ConflictException({ code: 'CASH_MORE_THAN_CUSTODY' });
      }
      const [account] = input.accountId
        ? await receivingAccounts(tx, COMPANY_SCOPE, input.accountId)
        : [];
      const custodian = await tx.distRep.count({
        where: { cashAccountId: input.accountId ?? null },
      });
      const foreign = account?.currency && account.currency !== baseCurrency;
      if (!account?.isActive || foreign || custodian) {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      }
      const entry = await this.journal.postSystemEntry(tx, ctx, {
        date: new Date(date),
        branchId: rep.branchId,
        memo: `توريد نقدية المندوب ${rep.name}`,
        sourceType: 'dist.settlement',
        sourceId: input.id,
        lines: [
          { accountId: account.id, debit: input.cashReceived },
          { accountId: rep.cashAccountId!, credit: input.cashReceived },
        ],
      });
      journalEntryId = entry.id;
      // A receipt reversed meanwhile would leave the rep owing less than nothing.
      if (compare(await this.custody(tx, rep.cashAccountId), '0') < 0) {
        throw new ConflictException({ code: 'CASH_MORE_THAN_CUSTODY' });
      }
    }

    const differences: Difference[] = [];
    let stockCountId: string | null = null;
    if (input.counts) {
      // A refused sale recorded after the count would take its goods off the books twice.
      if (await tx.distRepOp.count({ where: { repId: rep.id, status: 'refused' } })) {
        throw new ConflictException({ code: 'OPS_WAITING' });
      }
      const book = await this.vanStock(tx, rep.id, rep.vanWarehouseId);
      const key = (l: { itemId: string; lotCode?: string | null }) =>
        `${l.itemId}:${l.lotCode ?? ''}`;
      const counted = new Map(input.counts.map((c) => [key(c), c.qty]));
      // Every line on the van must be counted, so that nothing is taken as present by silence.
      if (book.some((b) => !counted.has(key(b))) || counted.size !== book.length) {
        throw new ConflictException({ code: 'VAN_CHANGED' });
      }
      for (const b of book) {
        const qty = counted.get(key(b))!;
        if (compare(qty, b.qty) !== 0) {
          differences.push({
            itemId: b.itemId,
            name: b.name,
            lotCode: b.lotCode,
            book: b.qty,
            counted: qty,
          });
        }
      }
      if (differences.length) {
        if (!input.offsetAccountId) {
          throw new BadRequestException({ code: 'OFFSET_ACCOUNT_REQUIRED' });
        }
        const items = [...new Set(differences.map((d) => d.itemId))];
        // The stock itself changes only when someone who holds counting completes this.
        const count = await this.stockCounts.start(tx, ctx, {
          warehouseId: rep.vanWarehouseId,
          date: new Date(await companyDay(tx, ctx.tenantId)),
          offsetAccountId: input.offsetAccountId,
          memo: `تسوية المندوب ${rep.name}`,
          itemIds: items,
        });
        await this.stockCounts.record(
          tx,
          ctx,
          count.id,
          input.counts
            .filter((c) => items.includes(c.itemId))
            .map((c) => ({ itemId: c.itemId, qty: c.qty, lotCode: c.lotCode })),
        );
        stockCountId = count.id;
      }
    }

    const summary = await this.figures(tx, rep.id, rep.vanWarehouseId, date);
    try {
      await tx.distSettlement.create({
        data: {
          id: input.id,
          tenantId: ctx.tenantId,
          repId: rep.id,
          date: new Date(date),
          cashExpected: expected,
          cashReceived: input.cashReceived,
          accountId: journalEntryId ? input.accountId : null,
          journalEntryId,
          stockCountId,
          summary: { ...summary, request },
          differences: differences as unknown as object[],
          note: input.note ?? null,
          createdBy: ctx.userId,
        },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      throw err;
    }
    await audit(tx, ctx, 'settlement.save', 'dist_settlement', input.id, {
      cashReceived: input.cashReceived,
      differences: differences.length,
    });
    return { id: input.id };
  }
}
