import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, splitGrossLine, sub } from '@trova/money';
import type { BranchScope } from '../authz/branch-scope.js';
import { requireWarehouse, warehouseIds } from '../authz/branch-docs.js';
import { toDate } from '../accounting/dates.js';
import { copayOf } from '../clinic/billing.service.js';
import { companyDay } from '../clinic/common.js';
import { writeAudit } from '../common/audit.js';
import { liveInvoices } from '../projects/billed.js';
import type { Ctx } from '../restaurant/common.js';
import { lineAmounts } from '../sales/line-math.js';
import { effectivePrice, listPrices } from '../sales/list-prices.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';

export interface DispenseInput {
  insurerId: string;
  warehouseId: string;
  /** Instead of the insurer's own: policies differ. */
  copayPercent?: number;
  lines: { itemId: string; qty: string }[];
}

export interface SellInput extends DispenseInput {
  /** Chosen by the caller: sending the same one again finds the first sale. */
  requestId: string;
  patientName: string;
  memberNo?: string;
  approvalNo?: string;
  accountId?: string;
  /** What the pharmacist was shown: refused if the price or the policy changed since. */
  patientShare: string;
}

/** Medicines dispensed to an insured patient (HANDOFF.md). */
@Injectable()
export class DispenseService {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
  ) {}

  async options(tx: TenantTx, scope: BranchScope) {
    const own = await warehouseIds(tx, scope);
    const warehouses = await tx.warehouse.findMany({
      where: { isActive: true, ...(own ? { id: { in: own } } : {}) },
      select: { id: true, nameAr: true },
      orderBy: { createdAt: 'asc' },
    });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const accounts = (await receivingAccounts(tx, scope))
      .filter((a) => a.isActive && (!a.currency || a.currency === baseCurrency))
      .map((a) => ({ id: a.id, code: a.code, nameAr: a.nameAr }));
    return { warehouses, accounts, currency: baseCurrency };
  }

  /** The lines as they will be invoiced, batches picked nearest expiry first, and the split. */
  async quote(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: DispenseInput) {
    await requireWarehouse(tx, scope, input.warehouseId);
    const warehouse = await tx.warehouse.findFirst({
      where: { id: input.warehouseId, isActive: true },
      select: { id: true },
    });
    if (!warehouse) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
    const insurer = await tx.clinicInsurer.findUnique({ where: { id: input.insurerId } });
    if (!insurer?.isActive) throw new ConflictException({ code: 'INSURER_NOT_FOUND' });
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const today = await companyDay(tx, ctx.tenantId);
    const ids = input.lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException({ code: 'ITEM_REPEATED' });
    const items = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: ids }, isActive: true, saleTaxCode: { is: { isActive: true } } },
          select: {
            id: true,
            nameAr: true,
            tracking: true,
            salePrice: true,
            salePriceGross: true,
            saleTaxCode: { select: { id: true, rate: true } },
          },
        })
      ).map((i) => [i.id, i]),
    );
    const listed = await listPrices(tx, insurer.customerId, ids);
    const lines = [];
    let total = '0';
    for (const { itemId, qty } of input.lines) {
      const item = items.get(itemId);
      const price = item ? effectivePrice(listed.get(itemId), item) : null;
      if (!item || !price) throw new ConflictException({ code: 'ITEM_NOT_SELLABLE' });
      if (item.tracking === 'serial') throw new ConflictException({ code: 'ITEM_SERIAL' });
      const parts =
        item.tracking === 'batch'
          ? await this.pickLots(tx, input.warehouseId, itemId, qty, today)
          : [{ qty, lotCode: undefined as string | undefined }];
      const rate = item.saleTaxCode!.rate.toFixed();
      for (const part of parts) {
        const amounts = price.gross
          ? splitGrossLine(part.qty, price.gross, '0', rate, baseCurrency)
          : lineAmounts(part.qty, price.unitPrice, '0', rate, baseCurrency);
        total = add(total, amounts.net, amounts.tax);
        lines.push({
          itemId,
          name: item.nameAr,
          qty: part.qty,
          ...(part.lotCode !== undefined ? { lotCode: part.lotCode } : {}),
          unitPrice: price.gross ?? price.unitPrice,
          ...(price.gross ? { priceIncludesTax: true as const } : {}),
          taxCodeId: item.saleTaxCode!.id,
          amount: add(amounts.net, amounts.tax),
        });
      }
    }
    const percent = input.copayPercent ?? insurer.copayPercent;
    const share = copayOf(total, percent, insurer.copayMax?.toFixed() ?? null, baseCurrency);
    return {
      lines,
      total,
      copayPercent: percent,
      patientShare: share,
      insurerShare: sub(total, share),
      customerId: insurer.customerId,
    };
  }

  /** Batches still in date, the one that expires first taken first. */
  private async pickLots(
    tx: TenantTx,
    warehouseId: string,
    itemId: string,
    qty: string,
    today: string,
  ) {
    const lots = await tx.$queryRaw<{ code: string; qty: string }[]>`
      SELECT m.lot_code AS "code", sum(m.qty)::text AS qty
        FROM stock_moves m
       WHERE m.lot_code IS NOT NULL AND m.warehouse_id = ${warehouseId}::uuid
         AND m.item_id = ${itemId}::uuid
       GROUP BY m.lot_code
      HAVING sum(m.qty) > 0
         AND (max(m.expiry_date) IS NULL OR max(m.expiry_date) >= ${today}::date)
       ORDER BY max(m.expiry_date) NULLS LAST, m.lot_code`;
    const picked: { qty: string; lotCode: string | undefined }[] = [];
    let left = qty;
    for (const lot of lots) {
      if (compare(left, '0') <= 0) break;
      const take = compare(lot.qty, left) < 0 ? lot.qty : left;
      picked.push({ qty: add('0', take), lotCode: lot.code });
      left = sub(left, take);
    }
    if (compare(left, '0') > 0) throw new ConflictException({ code: 'INSUFFICIENT_STOCK' });
    return picked;
  }

  async sell(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: SellInput) {
    // A second press waits here, then finds the first sale.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pharmacy_claim:${ctx.tenantId}:${input.requestId}`}, 0))`;
    const earlier = await tx.pharmacyClaim.findUnique({
      where: { id: input.requestId },
      select: { invoiceId: true, branchId: true, patientName: true },
    });
    if (earlier) {
      if (
        earlier.patientName !== input.patientName ||
        (scope.kind !== 'company' && !scope.ids.has(earlier.branchId))
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      const { number } = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: earlier.invoiceId },
        select: { number: true },
      });
      return { invoiceId: earlier.invoiceId, number, replayed: true };
    }
    const quote = await this.quote(tx, ctx, scope, input);
    if (compare(quote.patientShare, input.patientShare) !== 0) {
      throw new ConflictException({ code: 'SHARE_CHANGED' });
    }
    if (compare(quote.patientShare, '0') > 0 && !input.accountId) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const date = toDate(await companyDay(tx, ctx.tenantId));
    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId: quote.customerId,
      warehouseId: input.warehouseId,
      date,
      memo: input.approvalNo ? `تأمين ${input.approvalNo}` : 'تأمين',
      lines: quote.lines.map(({ name: _name, amount: _amount, ...line }) => line),
    });
    const posted = await this.invoices.postOrSubmit(tx, ctx, scope, doc.id, quote.patientShare);
    // A policy that sends it for approval would hand over medicine with nothing booked.
    if (posted.status !== 'posted') throw new ConflictException({ code: 'SALE_NEEDS_APPROVAL' });
    const invoice = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: doc.id },
      select: { number: true, total: true, branchId: true },
    });
    if (compare(invoice.total.toFixed(), quote.total) !== 0) {
      throw new ConflictException({ code: 'TOTAL_MISMATCH' });
    }
    if (compare(quote.patientShare, '0') > 0) {
      await this.receipts.create(tx, ctx, scope, {
        requestId: randomUUID(),
        customerId: quote.customerId,
        branchId: invoice.branchId,
        accountId: input.accountId!,
        date,
        amount: quote.patientShare,
        reference: invoice.number ?? undefined,
        allocations: [{ invoiceId: doc.id, amount: quote.patientShare }],
      });
    }
    await tx.pharmacyClaim.create({
      data: {
        id: input.requestId,
        tenantId: ctx.tenantId,
        branchId: invoice.branchId,
        insurerId: input.insurerId,
        invoiceId: doc.id,
        patientName: input.patientName,
        memberNo: input.memberNo ?? null,
        approvalNo: input.approvalNo ?? null,
        patientShare: quote.patientShare,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    // Ids only: the patient's details never go into the audit log.
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'pharmacy.insurance.sale',
      entity: 'sales_invoice',
      entityId: doc.id,
      after: { insurerId: input.insurerId },
    });
    return { invoiceId: doc.id, number: invoice.number };
  }

  /** What was dispensed on insurance between two days, and how much insurers still owe. */
  async claims(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    q: { from: string; to: string; insurerId?: string },
  ) {
    if (q.from > q.to) throw new BadRequestException({ code: 'DATE_RANGE' });
    const rows = await tx.pharmacyClaim.findMany({
      where: {
        insurerId: q.insurerId,
        ...(scope.kind === 'company' ? {} : { branchId: { in: [...scope.ids] } }),
        invoice: { date: { gte: toDate(q.from), lte: toDate(q.to) } },
      },
      include: {
        insurer: { select: { name: true } },
        invoice: { select: { number: true, total: true, date: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: 2001,
    });
    if (rows.length > 2000) throw new BadRequestException({ code: 'RANGE_TOO_LARGE' });
    const live = await liveInvoices(
      tx,
      rows.map((r) => r.invoiceId),
    );
    const open = new Map(
      (live.size
        ? await this.receipts.openInvoices(tx, { kind: 'company' }, null, [...live])
        : []
      ).map((i) => [i.id, i.open]),
    );
    // Patient names leave the screen with this list: who read it is kept.
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'pharmacy.claims.view',
      entity: 'tenant',
      entityId: ctx.tenantId,
      after: {},
    });
    return rows.map((r) => {
      const owed = live.has(r.invoiceId) ? (open.get(r.invoiceId) ?? '0') : '0';
      return {
        id: r.id,
        date: r.invoice.date.toISOString().slice(0, 10),
        insurer: r.insurer.name,
        patient: r.patientName,
        memberNo: r.memberNo,
        approvalNo: r.approvalNo,
        invoiceId: r.invoiceId,
        invoice: r.invoice.number,
        amount: r.invoice.total.toFixed(),
        patientShare: r.patientShare.toFixed(),
        owed,
        status: !live.has(r.invoiceId)
          ? ('cancelled' as const)
          : compare(owed, '0') > 0
            ? ('open' as const)
            : ('paid' as const),
      };
    });
  }
}
