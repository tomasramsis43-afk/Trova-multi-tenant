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
import { sellableLots, type SellableLot } from '../pos/pos.service.js';
import { effectivePrice, listPrices } from '../sales/list-prices.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { linkPatient } from './patient-link.js';
import { requireRx, saveRx, type Rx } from './rx.js';

const deskScope = (branchId: string): BranchScope => ({
  kind: 'branches',
  ids: new Set([branchId]),
});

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
  /** Required when a line is a controlled medicine. */
  rx?: Rx;
  /** Puts the sale in this patient's file, when there is one. */
  patientPhone?: string;
  /** The bill and batches the pharmacist was shown: refused if any of it changed since. */
  total: string;
  patientShare: string;
  picked: { itemId: string; qty: string; lotCode?: string }[];
}

const picks = (lines: SellInput['picked']) =>
  lines.map((l) => `${l.itemId}|${l.lotCode ?? ''}|${add('0', l.qty)}`).join(';');

/** Medicines dispensed to an insured patient (HANDOFF.md). */
@Injectable()
export class DispenseService {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
  ) {}

  /** The warehouses in reach, each with the cash and bank accounts of its own branch. */
  async options(tx: TenantTx, scope: BranchScope) {
    const own = await warehouseIds(tx, scope);
    const warehouses = await tx.warehouse.findMany({
      where: { isActive: true, ...(own ? { id: { in: own } } : {}) },
      select: { id: true, nameAr: true, branchId: true },
      orderBy: { createdAt: 'asc' },
    });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const out = [];
    for (const w of warehouses) {
      const accounts = (await receivingAccounts(tx, deskScope(w.branchId)))
        .filter((a) => a.isActive && (!a.currency || a.currency === baseCurrency))
        .map((a) => ({ id: a.id, code: a.code, nameAr: a.nameAr }));
      out.push({ id: w.id, nameAr: w.nameAr, accounts });
    }
    return { warehouses: out, currency: baseCurrency };
  }

  /** Medicines and other items that can be dispensed, with what the warehouse holds. */
  async search(tx: TenantTx, scope: BranchScope, warehouseId: string, q: string) {
    await requireWarehouse(tx, scope, warehouseId);
    const contains = { contains: q, mode: 'insensitive' as const };
    const drugs = await tx.drugInfo.findMany({
      where: { ingredient: contains },
      select: { itemId: true },
      take: 50,
    });
    const items = await tx.item.findMany({
      where: {
        isActive: true,
        tracking: { not: 'serial' },
        salePrice: { not: null },
        saleTaxCode: { is: { isActive: true } },
        OR: [
          { nameAr: contains },
          { nameEn: contains },
          { sku: contains },
          { barcode: contains },
          { extraBarcodes: { some: { code: contains } } },
          { id: { in: drugs.map((d) => d.itemId) } },
        ],
      },
      select: {
        id: true,
        nameAr: true,
        drugInfo: { select: { ingredient: true, strength: true, form: true } },
        balances: { where: { warehouseId }, select: { qty: true } },
      },
      orderBy: { nameAr: 'asc' },
      take: 20,
    });
    return items.map((i) => ({
      itemId: i.id,
      name: i.nameAr,
      ingredient: i.drugInfo?.ingredient ?? null,
      strength: i.drugInfo?.strength ?? null,
      form: i.drugInfo?.form ?? null,
      qty: add('0', ...i.balances.map((b) => b.qty.toFixed())),
    }));
  }

  /** The lines as they will be invoiced to this customer, batches picked nearest expiry first. */
  async priced(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    customerId: string,
    input: { warehouseId: string; lines: { itemId: string; qty: string }[] },
  ) {
    await requireWarehouse(tx, scope, input.warehouseId);
    const warehouse = await tx.warehouse.findFirst({
      where: { id: input.warehouseId, isActive: true },
      select: { id: true },
    });
    if (!warehouse) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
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
    const listed = await listPrices(tx, customerId, ids);
    // Less what a till sold and has not posted yet.
    const lots = await sellableLots(tx, input.warehouseId);
    const lines = [];
    let total = '0';
    for (const { itemId, qty } of input.lines) {
      const item = items.get(itemId);
      const price = item ? effectivePrice(listed.get(itemId), item) : null;
      if (!item || !price) throw new ConflictException({ code: 'ITEM_NOT_SELLABLE' });
      if (item.tracking === 'serial') throw new ConflictException({ code: 'ITEM_SERIAL' });
      const parts =
        item.tracking === 'batch'
          ? this.pickLots(lots.get(itemId) ?? [], qty, today)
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
    return { lines, total, currency: baseCurrency };
  }

  /** The lines and how the bill splits between the patient and the insurer. */
  async quote(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: DispenseInput) {
    const insurer = await tx.clinicInsurer.findUnique({ where: { id: input.insurerId } });
    if (!insurer?.isActive) throw new ConflictException({ code: 'INSURER_NOT_FOUND' });
    const { lines, total, currency } = await this.priced(tx, ctx, scope, insurer.customerId, input);
    const percent = input.copayPercent ?? insurer.copayPercent;
    const share = copayOf(total, percent, insurer.copayMax?.toFixed() ?? null, currency);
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
  private pickLots(lots: SellableLot[], qty: string, today: string) {
    const picked: { qty: string; lotCode: string | undefined }[] = [];
    let left = qty;
    for (const lot of lots) {
      if (compare(left, '0') <= 0) break;
      if (lot.expiryDate !== null && lot.expiryDate < today) continue;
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
        throw new ConflictException({ code: 'CLAIM_REQUEST_REUSED' });
      }
      const { number } = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: earlier.invoiceId },
        select: { number: true },
      });
      return { invoiceId: earlier.invoiceId, number, replayed: true };
    }
    // Invoicing locks the insurer's customer row further on; taken first, two counters queue
    // here instead of deadlocking, and pick their batches one after the other.
    await tx.$executeRaw`SELECT 1 FROM customers
      WHERE id = (SELECT customer_id FROM clinic_insurers WHERE id = ${input.insurerId}::uuid)
        FOR UPDATE`;
    const quote = await this.quote(tx, ctx, scope, input);
    this.expectAsShown(quote, input);
    const sale = await this.post(tx, ctx, scope, quote, {
      customerId: quote.customerId,
      warehouseId: input.warehouseId,
      accountId: input.accountId,
      memo: input.approvalNo ? `تأمين ${input.approvalNo}` : 'تأمين',
      rx: input.rx,
    });
    await linkPatient(tx, ctx.tenantId, sale.invoiceId, input.patientPhone);
    await tx.pharmacyClaim.create({
      data: {
        id: input.requestId,
        tenantId: ctx.tenantId,
        branchId: sale.branchId,
        insurerId: input.insurerId,
        invoiceId: sale.invoiceId,
        patientName: input.patientName,
        memberNo: input.memberNo ?? null,
        approvalNo: input.approvalNo ?? null,
        patientShare: quote.patientShare,
        receiptId: sale.receiptId,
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
      entityId: sale.invoiceId,
      after: { insurerId: input.insurerId },
    });
    return { invoiceId: sale.invoiceId, number: sale.number };
  }

  /** Refused when the bill, the share or the batches are not those the pharmacist was shown. */
  expectAsShown(
    quote: { total: string; patientShare: string; lines: SellInput['picked'] },
    shown: Pick<SellInput, 'total' | 'patientShare' | 'picked'>,
  ): void {
    if (
      compare(quote.patientShare, shown.patientShare) !== 0 ||
      compare(quote.total, shown.total) !== 0 ||
      picks(quote.lines) !== picks(shown.picked)
    ) {
      throw new ConflictException({ code: 'SHARE_CHANGED' });
    }
  }

  /** The posted invoice of a quote, and the receipt of what the patient pays of it. */
  async post(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    quote: Pick<Awaited<ReturnType<DispenseService['priced']>>, 'lines' | 'total'> & {
      patientShare: string;
    },
    to: { customerId: string; warehouseId: string; accountId?: string; memo: string; rx?: Rx },
  ) {
    await requireRx(
      tx,
      quote.lines.map((l) => l.itemId),
      to.rx,
    );
    if (compare(quote.patientShare, '0') > 0 && !to.accountId) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const date = toDate(await companyDay(tx, ctx.tenantId));
    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId: to.customerId,
      warehouseId: to.warehouseId,
      date,
      memo: to.memo,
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
    await saveRx(tx, ctx, doc.id, to.rx);
    let receiptId: string | null = null;
    if (compare(quote.patientShare, '0') > 0) {
      // Money goes into a cash or bank account of the warehouse's branch, never any asset.
      ({ id: receiptId } = await this.receipts.create(tx, ctx, deskScope(invoice.branchId), {
        requestId: randomUUID(),
        customerId: to.customerId,
        branchId: invoice.branchId,
        accountId: to.accountId!,
        date,
        amount: quote.patientShare,
        reference: invoice.number ?? undefined,
        allocations: [{ invoiceId: doc.id, amount: quote.patientShare }],
      }));
    }
    return { invoiceId: doc.id, number: invoice.number, branchId: invoice.branchId, receiptId };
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
    const reversed = new Set(
      (
        await tx.salesReceipt.findMany({
          where: {
            id: { in: rows.flatMap((r) => r.receiptId ?? []) },
            reversal: { isNot: null },
          },
          select: { id: true },
        })
      ).map((r) => r.id),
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
      const open_ = live.has(r.invoiceId) ? (open.get(r.invoiceId) ?? '0') : '0';
      const gone = r.receiptId !== null && reversed.has(r.receiptId);
      // A patient's receipt taken back is the patient's debt, not the insurer's.
      const patientDue = gone && live.has(r.invoiceId) ? r.patientShare.toFixed() : '0';
      const rest = sub(open_, patientDue);
      const owed = compare(rest, '0') > 0 ? rest : '0';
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
        patientDue,
        /** Cancelled with the patient's money still in: its receipt is to be reversed. */
        refundDue: !live.has(r.invoiceId) && r.receiptId !== null && !gone,
        status: !live.has(r.invoiceId)
          ? ('cancelled' as const)
          : compare(open_, '0') > 0
            ? ('open' as const)
            : ('paid' as const),
      };
    });
  }
}
