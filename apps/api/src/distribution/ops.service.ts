import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, offerDiscounts, sub } from '@trova/money';
import { COMPANY_SCOPE } from '../authz/branch-scope.js';
import { PrismaService } from '../database/prisma.service.js';
import { CreditNoteService } from '../sales/credit-note.service.js';
import { effectivePrice, listPrices } from '../sales/list-prices.js';
import { offersOn } from '../sales/offers.js';
import { ReceiptService } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { audit, isDuplicate, type Ctx, type NoSaleReason } from './common.js';
import { LoadsService } from './loads.service.js';
import { VisitsService } from './visits.service.js';

export type SaleOp = {
  kind: 'sale';
  lines: {
    itemId: string;
    qty: string;
    unitPrice: string;
    priceIncludesTax?: true;
    taxCodeId: string;
    lotCode?: string;
    discount?: string;
  }[];
  /** What the phone showed the customer. */
  total: string;
  /** Cash taken now; "0" is a sale on credit. */
  paid: string;
};
export type CollectOp = { kind: 'collect'; amount: string };
export type ReturnOp = {
  kind: 'return';
  invoiceId: string;
  lines: { invoiceLineNo: number; qty: string }[];
  reason: string;
  /** Damaged and expired goods go to their own warehouse, not back on sale. */
  condition?: 'good' | 'damaged' | 'expired';
};

export type VisitOp = {
  kind: 'visit';
  outcome: 'visited' | 'no_sale' | 'closed';
  reason?: NoSaleReason;
  note?: string;
  latitude?: number;
  longitude?: number;
};

export type RepOp = { id: string; at: string; customerId: string } & (
  SaleOp | CollectOp | ReturnOp | VisitOp
);

export interface OpResult {
  id: string;
  status: string;
  errorCode: string | null;
  number: string | null;
}

/** Long days of offline work arrive at once on a slow free server. */
const LONG = { timeout: 30_000 };

/** A phone that was offline longer than this waits for a supervisor. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type Rep = {
  id: string;
  salespersonId: string;
  vanWarehouseId: string;
  branchId: string;
  isActive: boolean;
};

/** What a supervisor's retry lets through that the phone's own sending does not. */
interface Override {
  accept: boolean;
}

/**
 * The work a rep does on the phone. Each operation is all or nothing and keyed by the phone's
 * own id; one the server cannot accept is kept with its reason, never dropped, because the
 * goods or the money have already changed hands.
 */
@Injectable()
export class OpsService {
  private readonly log = new Logger(OpsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
    private readonly creditNotes: CreditNoteService,
    private readonly visits: VisitsService,
    private readonly loads: LoadsService,
  ) {}

  /** In the order given: a later operation may count on an earlier one. */
  async submit(ctx: Ctx, rep: Rep, ops: RepOp[]): Promise<OpResult[]> {
    const results: OpResult[] = [];
    for (const op of ops) {
      try {
        results.push(await this.one(ctx, rep, op, { accept: false }));
      } catch (err) {
        // A fault of ours: the phone keeps this one and sends it again; the rest still go.
        this.log.error(err);
        results.push({ id: op.id, status: 'retry', errorCode: null, number: null });
      }
    }
    return results;
  }

  private async one(ctx: Ctx, rep: Rep, op: RepOp, o: Override): Promise<OpResult> {
    const { id, at, ...payload } = op;
    const row = {
      id,
      tenantId: ctx.tenantId,
      repId: rep.id,
      kind: op.kind,
      payload: payload as object,
      occurredAt: new Date(at),
      createdBy: ctx.userId,
    };
    try {
      return await this.prisma.forContext(
        ctx,
        async (tx) => {
          await this.lockRep(tx, rep.id);
          const earlier = await this.find(tx, rep, id);
          if (earlier) return earlier;
          // Claimed first: a second copy of the same operation waits here and then fails.
          await tx.distRepOp.create({ data: { ...row, status: 'posted' } });
          const made = await this.apply(tx, ctx, rep, op, o);
          await tx.distRepOp.update({
            where: { tenantId_id: { tenantId: ctx.tenantId, id } },
            data: { docId: made.docId, number: made.number },
          });
          await audit(tx, ctx, `op.${op.kind}`, 'dist_rep_op', id, { number: made.number });
          return { id, status: 'posted', errorCode: null, number: made.number };
        },
        LONG,
      );
    } catch (err) {
      if (isDuplicate(err)) {
        const kept = await this.prisma.forContext(ctx, (tx) => this.find(tx, rep, id));
        if (kept) return kept;
      }
      // A fault of the server is not a refusal: the phone keeps it and sends it again.
      if (!(err instanceof HttpException) || err.getStatus() >= 500) throw err;
      const body = err.getResponse();
      const code =
        typeof body === 'object' && 'code' in body ? String(body.code) : 'OPERATION_REFUSED';
      // Somebody else's operation: say no without keeping or showing anything of it.
      if (code === 'REQUEST_ID_REUSED') {
        return { id, status: 'refused', errorCode: code, number: null };
      }
      return this.prisma.forContext(ctx, async (tx) => {
        const kept = await tx.distRepOp.upsert({
          where: { tenantId_id: { tenantId: ctx.tenantId, id } },
          create: { ...row, status: 'refused', errorCode: code },
          update: {},
        });
        return { id, status: kept.status, errorCode: kept.errorCode, number: kept.number };
      });
    }
  }

  /** One rep's operations take turns, and always lock the rep first. */
  private async lockRep(tx: TenantTx, repId: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM dist_reps WHERE id = ${repId}::uuid FOR UPDATE`;
  }

  private async find(tx: TenantTx, rep: Rep, id: string): Promise<OpResult | null> {
    const row = await tx.distRepOp.findFirst({ where: { id } });
    if (!row) return null;
    if (row.repId !== rep.id) throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    return { id, status: row.status, errorCode: row.errorCode, number: row.number };
  }

  private async apply(
    tx: TenantTx,
    ctx: Ctx,
    rep: Rep,
    op: RepOp,
    o: Override,
  ): Promise<{ docId: string; number: string | null }> {
    const at = new Date(op.at);
    const now = Date.now();
    if (!o.accept && !rep.isActive) throw new ConflictException({ code: 'REP_STOPPED' });
    if (!o.accept && now - at.getTime() > MAX_AGE_MS) {
      throw new ConflictException({ code: 'OPERATION_TOO_OLD' });
    }
    const onRoute = await tx.distRouteStop.count({
      where: { customerId: op.customerId, route: { repId: rep.id, isActive: true } },
    });
    if (!o.accept && !onRoute) throw new ConflictException({ code: 'CUSTOMER_NOT_ON_ROUTE' });
    const date = await this.day(tx, ctx.tenantId, new Date(Math.min(at.getTime(), now)));
    if (op.kind === 'sale') return this.sale(tx, ctx, rep, op, date, o);
    if (op.kind === 'collect') return this.collect(tx, ctx, rep, op, date);
    if (op.kind === 'visit') {
      const { id } = await this.visits.record(tx, ctx, rep.id, op, {
        date,
        at,
        anyRoute: o.accept,
      });
      return { docId: id, number: null };
    }
    return this.takeBack(tx, ctx, rep, op, date);
  }

  private async day(tx: TenantTx, tenantId: string, at: Date): Promise<Date> {
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true },
    });
    return new Date(new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at));
  }

  /** The account that holds the rep's collected cash, opened the first time money is taken. */
  private async cashAccount(tx: TenantTx, ctx: Ctx, repId: string): Promise<string> {
    await this.lockRep(tx, repId);
    const rep = await tx.distRep.findUniqueOrThrow({ where: { id: repId } });
    if (rep.cashAccountId) return rep.cashAccountId;
    const main = await tx.account.findFirst({
      where: { code: '1101' },
      select: { parentId: true },
    });
    const taken = new Set(
      (
        await tx.account.findMany({
          where: { code: { startsWith: 'REP-' } },
          select: { code: true },
        })
      ).map((a) => a.code),
    );
    let n = taken.size + 1;
    while (taken.has(`REP-${n}`)) n++;
    const account = await tx.account.create({
      data: {
        tenantId: ctx.tenantId,
        code: `REP-${n}`,
        nameAr: `عهدة المندوب ${rep.name}`,
        nameEn: `Cash with ${rep.name}`,
        type: 'asset',
        parentId: main?.parentId ?? null,
      },
      select: { id: true },
    });
    await tx.distRep.update({ where: { id: repId }, data: { cashAccountId: account.id } });
    return account.id;
  }

  /** The price is the company's, not the phone's: a changed price waits for a supervisor. */
  private async expectPrices(
    tx: TenantTx,
    tenantId: string,
    customerId: string,
    lines: SaleOp['lines'],
    date: Date,
    at: Date,
  ) {
    const ids = lines.map((l) => l.itemId);
    const items = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: ids } },
          select: { id: true, salePrice: true, salePriceGross: true, saleTaxCodeId: true },
        })
      ).map((i) => [i.id, i]),
    );
    const listed = await listPrices(tx, customerId, ids);
    const offers = await offersOn(tx, date, ids, at);
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const offered = offerDiscounts(lines, (id) => offers.get(id) ?? [], baseCurrency);
    for (const [i, l] of lines.entries()) {
      const item = items.get(l.itemId);
      if (!item) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
      const price = effectivePrice(listed.get(l.itemId), item);
      const shown = price && (l.priceIncludesTax ? price.gross : price.unitPrice);
      if (
        !shown ||
        compare(shown, l.unitPrice) !== 0 ||
        // A price typed with the tax inside is only sold that way.
        !!price.gross !== !!l.priceIncludesTax ||
        item.saleTaxCodeId !== l.taxCodeId
      ) {
        throw new ConflictException({ code: 'PRICE_CHANGED' });
      }
      // The discount is the company's offer too, never the rep's own.
      if (compare(offered[i]!, l.discount ?? '0') !== 0) {
        throw new ConflictException({ code: 'OFFER_CHANGED' });
      }
    }
  }

  private async sale(
    tx: TenantTx,
    ctx: Ctx,
    rep: Rep,
    op: SaleOp & { id: string; customerId: string; at: string },
    date: Date,
    o: Override,
  ) {
    if (!o.accept)
      await this.expectPrices(tx, ctx.tenantId, op.customerId, op.lines, date, new Date(op.at));
    const draft = await this.invoices.createDraft(tx, ctx, COMPANY_SCOPE, {
      customerId: op.customerId,
      warehouseId: rep.vanWarehouseId,
      salespersonId: rep.salespersonId,
      date,
      lines: op.lines,
    });
    const built = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: draft.id },
      select: { total: true },
    });
    const total = built.total.toFixed();
    if (compare(total, op.total) !== 0) throw new ConflictException({ code: 'TOTAL_MISMATCH' });
    if (compare(op.paid, total) > 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    const posted = await this.invoices.postOrSubmit(tx, ctx, COMPANY_SCOPE, draft.id, op.paid);
    // The goods are with the customer: a sale that must be approved first cannot wait half done.
    if (posted.status !== 'posted') throw new ConflictException({ code: 'APPROVAL_REQUIRED' });
    if (compare(op.paid, '0') > 0) {
      await this.receipts.create(tx, ctx, COMPANY_SCOPE, {
        requestId: op.id,
        customerId: op.customerId,
        branchId: rep.branchId,
        accountId: await this.cashAccount(tx, ctx, rep.id),
        date,
        amount: op.paid,
        allocations: [{ invoiceId: draft.id, amount: op.paid }],
      });
    }
    const key = {
      tenantId_repId_customerId_date: {
        tenantId: ctx.tenantId,
        repId: rep.id,
        customerId: op.customerId,
        date,
      },
    };
    await tx.distVisit.upsert({
      where: key,
      create: {
        tenantId: ctx.tenantId,
        repId: rep.id,
        customerId: op.customerId,
        date,
        outcome: 'sold',
        createdBy: ctx.userId,
      },
      update: { outcome: 'sold', reason: null },
    });
    return { docId: draft.id, number: posted.number };
  }

  /** Against what is owed, oldest due first; anything over it stays as the customer's advance. */
  private async collect(
    tx: TenantTx,
    ctx: Ctx,
    rep: Rep,
    op: CollectOp & { id: string; customerId: string },
    date: Date,
  ) {
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${op.customerId}::uuid FOR UPDATE`;
    const open = await this.receipts.openInvoices(tx, COMPANY_SCOPE, op.customerId);
    let left = op.amount;
    const allocations: { invoiceId: string; amount: string }[] = [];
    // A receipt cannot settle an invoice dated after it; the rest stays as an advance.
    for (const invoice of open.filter((i) => !i.currency && i.date <= date)) {
      if (compare(left, '0') <= 0) break;
      const amount = compare(left, invoice.open) < 0 ? left : invoice.open;
      allocations.push({ invoiceId: invoice.id, amount });
      left = sub(left, amount);
    }
    const receipt = await this.receipts.create(tx, ctx, COMPANY_SCOPE, {
      requestId: op.id,
      customerId: op.customerId,
      branchId: rep.branchId,
      accountId: await this.cashAccount(tx, ctx, rep.id),
      date,
      amount: add('0', op.amount),
      allocations,
    });
    return { docId: receipt.id, number: receipt.number };
  }

  /** Only what was sold from this van, so that the goods go back where they came from. */
  private async takeBack(
    tx: TenantTx,
    ctx: Ctx,
    rep: Rep,
    op: ReturnOp & { customerId: string },
    date: Date,
  ) {
    const invoice = await tx.salesInvoice.findUnique({
      where: { id: op.invoiceId },
      select: { warehouseId: true, customerId: true },
    });
    if (invoice?.warehouseId !== rep.vanWarehouseId || invoice.customerId !== op.customerId) {
      throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    }
    const draft = await this.creditNotes.createDraft(tx, ctx, COMPANY_SCOPE, {
      invoiceId: op.invoiceId,
      date,
      reason: op.reason,
      lines: op.lines,
    });
    const posted = await this.creditNotes.postOrSubmit(tx, ctx, COMPANY_SCOPE, draft.id);
    if (posted.status !== 'posted') throw new ConflictException({ code: 'APPROVAL_REQUIRED' });
    if (op.condition && op.condition !== 'good') {
      await this.loads.setAside(tx, ctx, rep.id, draft.id, date.toISOString().slice(0, 10));
    }
    return { docId: draft.id, number: posted.number };
  }

  /** What is waiting for someone to look at it. */
  async refused(tx: TenantTx) {
    const rows = await tx.distRepOp.findMany({
      where: { status: 'refused' },
      include: { rep: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    type Kept = {
      customerId: string;
      total?: string;
      paid?: string;
      amount?: string;
      lines?: {
        itemId?: string;
        qty: string;
        unitPrice?: string;
        priceIncludesTax?: true;
        discount?: string;
      }[];
    };
    const kept = rows.map((r) => r.payload as unknown as Kept);
    const customers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: kept.map((p) => p.customerId) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    const items = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: kept.flatMap((p) => p.lines?.flatMap((l) => l.itemId ?? []) ?? []) } },
          select: { id: true, nameAr: true, salePrice: true, salePriceGross: true },
        })
      ).map((i) => [i.id, i]),
    );
    const result = [];
    const { baseCurrency, timezone } = await tx.tenant.findFirstOrThrow({
      select: { baseCurrency: true, timezone: true },
    });
    for (const [n, r] of rows.entries()) {
      const p = kept[n]!;
      const listed = await listPrices(tx, p.customerId);
      const sold = r.kind === 'sale' ? (p.lines ?? []) : [];
      // What the offers of that moment give, beside what the phone took off.
      const offers = await offersOn(
        tx,
        new Date(new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(r.occurredAt)),
        sold.map((l) => l.itemId!),
        r.occurredAt,
      );
      const due = offerDiscounts(
        sold.map((l) => ({ itemId: l.itemId!, qty: l.qty, unitPrice: l.unitPrice! })),
        (id) => offers.get(id) ?? [],
        baseCurrency,
      );
      result.push({
        id: r.id,
        rep: r.rep,
        kind: r.kind,
        errorCode: r.errorCode,
        occurredAt: r.occurredAt.toISOString(),
        customer: customers.get(p.customerId) ?? '',
        total: p.total ?? p.amount ?? null,
        paid: p.paid ?? null,
        lines: (r.kind === 'sale' ? (p.lines ?? []) : []).map((l, i) => {
          const item = items.get(l.itemId!);
          const price = item && effectivePrice(listed.get(item.id), item);
          return {
            name: item?.nameAr ?? '',
            qty: l.qty,
            unitPrice: l.unitPrice!,
            discount: l.discount ?? '0',
            offered: due[i]!,
            /** What the company charges now, typed the same way. */
            current: (l.priceIncludesTax ? price?.gross : price?.unitPrice) ?? null,
          };
        }),
      });
    }
    return result;
  }

  private async refusedRow(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM dist_rep_ops WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.distRepOp.findFirst({ where: { id } });
    if (!row) throw new NotFoundException({ code: 'OPERATION_NOT_FOUND' });
    if (row.status !== 'refused') throw new ConflictException({ code: 'OPERATION_DECIDED' });
    return row;
  }

  /**
   * Run it again as the phone sent it, now accepting the phone's prices, its age and a
   * customer since taken off the route. It stays refused, with the new reason, if it still fails.
   */
  async retry(ctx: Ctx, id: string): Promise<OpResult> {
    try {
      return await this.prisma.forContext(
        ctx,
        async (tx) => {
          const row = await this.refusedRow(tx, id);
          await this.lockRep(tx, row.repId);
          const rep = await tx.distRep.findUniqueOrThrow({ where: { id: row.repId } });
          const op = {
            ...(row.payload as object),
            id,
            at: row.occurredAt.toISOString(),
          } as RepOp;
          const made = await this.apply(tx, ctx, rep, op, { accept: true });
          await tx.distRepOp.update({
            where: { tenantId_id: { tenantId: ctx.tenantId, id } },
            data: { status: 'posted', errorCode: null, docId: made.docId, number: made.number },
          });
          await audit(tx, ctx, 'op.retry', 'dist_rep_op', id, { number: made.number });
          return { id, status: 'posted', errorCode: null, number: made.number };
        },
        LONG,
      );
    } catch (err) {
      if (!(err instanceof HttpException) || err.getStatus() >= 500) throw err;
      const body = err.getResponse();
      const code = typeof body === 'object' && 'code' in body ? String(body.code) : null;
      if (code && code !== 'OPERATION_DECIDED' && code !== 'OPERATION_NOT_FOUND') {
        await this.prisma.forContext(ctx, (tx) =>
          tx.distRepOp.updateMany({ where: { id, status: 'refused' }, data: { errorCode: code } }),
        );
      }
      throw err;
    }
  }

  /** Set aside for good: the money or goods are settled some other way. */
  async void(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.refusedRow(tx, id);
    await tx.distRepOp.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id } },
      data: { status: 'voided' },
    });
    await audit(tx, ctx, 'op.void', 'dist_rep_op', id);
  }
}
