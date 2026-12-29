import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, allocate, compare, currencyDecimals, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { liveInvoices } from '../projects/billed.js';
import type { Ctx } from '../restaurant/common.js';
import { nextSalesNumber } from '../sales/posting.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { audit, lockSettings, requireExact, soldUnits } from './common.js';
import { MAX_INSTALLMENTS, monthsAfter } from './schedule.js';

export interface SaleInput {
  unitId: string;
  customerId: string;
  date?: string;
  price: string;
  downPayment?: string;
  /** How many instalments the rest is split into; 0 means it is all due with the down payment. */
  count: number;
  frequencyMonths: number;
  firstDue?: string;
  taxCodeId: string;
  externalNo?: string | null;
  notes?: string | null;
}

export interface SaleCollectInput {
  requestId: string;
  accountId: string;
  amount: string;
  date?: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const desk = (branchId: string): BranchScope => ({ kind: 'branches', ids: new Set([branchId]) });

/**
 * A ready unit of the company's own: one sales invoice for the whole price on the day of sale,
 * and a plan of instalments the buyer pays it by. Money goes to the earliest instalment first.
 */
@Injectable()
export class UnitSalesService {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
  ) {}

  private async item(tx: TenantTx, ctx: Ctx): Promise<string> {
    const s = await lockSettings(tx, ctx.tenantId);
    if (s.saleItemId) return s.saleItemId;
    let sku = 'UNIT-SALE';
    for (let n = 2; await tx.item.count({ where: { sku } }); n++) sku = `UNIT-SALE-${n}`;
    const item = await tx.item.create({
      data: {
        tenantId: ctx.tenantId,
        sku,
        nameAr: 'بيع وحدة عقارية',
        nameEn: 'Property unit sale',
        baseUnit: 'وحدة',
        isStocked: false,
      },
      select: { id: true },
    });
    await tx.reSettings.update({
      where: { tenantId: ctx.tenantId },
      data: { saleItemId: item.id },
      select: { tenantId: true },
    });
    return item.id;
  }

  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: SaleInput) {
    // A sale and a lease of one unit queue here.
    await tx.$executeRaw`SELECT 1 FROM re_units WHERE id = ${input.unitId}::uuid FOR UPDATE`;
    const unit = await tx.reUnit.findUnique({ where: { id: input.unitId } });
    const property = unit
      ? await tx.reProperty.findUnique({ where: { id: unit.propertyId } })
      : null;
    if (!unit?.isActive || !property?.isActive || !inBranchScope(scope, property.branchId)) {
      throw new NotFoundException({ code: 'UNIT_NOT_FOUND' });
    }
    // Another owner's unit is not the company's to invoice.
    if (property.ownerId) throw new ConflictException({ code: 'UNIT_MANAGED' });
    if ((await soldUnits(tx, [unit.id])).size) throw new ConflictException({ code: 'UNIT_SOLD' });
    const today = await companyDay(tx, ctx.tenantId);
    const date = toDate(input.date ?? today);
    // A later date would refuse the down payment taken today.
    if (date > toDate(today)) throw new BadRequestException({ code: 'SALE_IN_FUTURE' });
    // A lease holds the unit while it runs, and an ended one up to the day it ended.
    const leased = await tx.reLease.count({
      where: {
        unitId: unit.id,
        OR: [
          { status: 'active', endDate: { gte: date } },
          { status: 'ended', endedOn: { gte: date } },
        ],
      },
    });
    if (leased) throw new ConflictException({ code: 'UNIT_ALREADY_LEASED' });
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { isActive: true },
    });
    if (!customer?.isActive) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });

    const down = input.downPayment ?? '0';
    await requireExact(tx, input.price);
    await requireExact(tx, down);
    const rest = sub(input.price, down);
    if (compare(rest, '0') < 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    const count = compare(rest, '0') === 0 ? 0 : input.count;
    if (count > MAX_INSTALLMENTS) throw new BadRequestException({ code: 'LEASE_PERIODS_INVALID' });
    const first = toDate(input.firstDue ?? iso(monthsAfter(date, input.frequencyMonths)));
    if (first < date) throw new BadRequestException({ code: 'DUE_BEFORE_SALE' });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const parts = count
      ? allocate(rest, Array<string>(count).fill('1'), currencyDecimals(baseCurrency))
      : [];
    if (parts.some((p) => compare(p, '0') <= 0)) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const plan = [
      // What is paid on the day: the down payment, or the whole price when nothing is deferred.
      ...(compare(down, '0') > 0 || !count
        ? [{ dueDate: date, amount: count ? down : input.price }]
        : []),
      ...parts.map((amount, n) => ({
        dueDate: monthsAfter(first, n * input.frequencyMonths),
        amount,
      })),
    ];

    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: property.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'WAREHOUSE_NOT_FOUND' });
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: property.branchId },
      select: { code: true },
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      property.branchId,
      branch.code,
      'USL',
      date.getUTCFullYear(),
    );
    const at = desk(property.branchId);
    const doc = await this.invoices.createDraft(tx, ctx, at, {
      customerId: input.customerId,
      warehouseId: warehouse.id,
      date,
      // Not late as a whole until the last instalment is: each one is chased on its own.
      dueDate: plan.at(-1)!.dueDate,
      memo: `عقد بيع ${number}، ${property.name}، وحدة ${unit.code}`,
      lines: [
        {
          itemId: await this.item(tx, ctx),
          qty: '1',
          unitPrice: input.price,
          priceIncludesTax: true,
          taxCodeId: input.taxCodeId,
          description: `بيع وحدة ${unit.code}، ${property.name}`,
        },
      ],
    });
    const posted = await this.invoices.postOrSubmit(tx, ctx, at, doc.id);
    if (posted.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NEEDS_APPROVAL' });

    const sale = await tx.reSale.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: property.branchId,
        unitId: unit.id,
        customerId: input.customerId,
        number,
        date,
        price: input.price,
        downPayment: down,
        externalNo: input.externalNo ?? null,
        notes: input.notes ?? null,
        invoiceId: doc.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.installment.createMany({
      data: plan.map((p, n) => ({
        tenantId: ctx.tenantId,
        branchId: property.branchId,
        source: 'sale',
        sourceId: sale.id,
        customerId: input.customerId,
        seq: n + 1,
        dueDate: p.dueDate,
        amount: p.amount,
        invoiceId: doc.id,
      })),
    });
    await audit(tx, ctx, 'sale.create', 're_sale', sale.id, { number });
    return { id: sale.id, number };
  }

  /**
   * Each sale's instalments with what is in: receipts not reversed, given to the earliest first.
   * A partial credit note lowers the price from the last instalment back. A sale whose invoice
   * was credited in full is cancelled; what had been received is still shown.
   */
  private async plans(tx: TenantTx, sales: { id: string; invoiceId: string }[]) {
    const rows = await tx.installment.findMany({
      where: { source: 'sale', sourceId: { in: sales.map((s) => s.id) } },
      orderBy: { seq: 'asc' },
    });
    const invoiceIds = sales.map((s) => s.invoiceId);
    const live = await liveInvoices(tx, invoiceIds);
    const received = new Map(
      (
        await tx.salesReceiptAllocation.groupBy({
          by: ['invoiceId'],
          where: { invoiceId: { in: invoiceIds }, receipt: { reversal: { is: null } } },
          _sum: { amount: true },
        })
      ).map((r) => [r.invoiceId, r._sum.amount?.toFixed() ?? '0']),
    );
    const notes = await tx.salesCreditNote.findMany({
      where: { invoiceId: { in: invoiceIds }, status: 'posted' },
      select: { invoiceId: true, total: true },
    });
    return new Map(
      sales.map((s) => {
        const got = received.get(s.invoiceId) ?? '0';
        const credited = add(
          '0',
          ...notes.filter((n) => n.invoiceId === s.invoiceId).map((n) => n.total.toFixed()),
        );
        const mine = rows.filter((r) => r.sourceId === s.id);
        const amounts = mine.map((r) => r.amount.toFixed());
        let off = credited;
        for (let i = amounts.length - 1; i >= 0; i--) {
          const cut = compare(off, amounts[i]!) < 0 ? off : amounts[i]!;
          amounts[i] = sub(amounts[i]!, cut);
          off = sub(off, cut);
        }
        let left = got;
        const plan = mine.map((r, i) => {
          const amount = amounts[i]!;
          const taken = compare(left, amount) < 0 ? left : amount;
          left = sub(left, taken);
          return { id: r.id, seq: r.seq, dueDate: iso(r.dueDate), amount, paid: taken };
        });
        const cancelled = !live.has(s.invoiceId);
        return [s.id, { cancelled, received: got, credited, rows: plan }] as const;
      }),
    );
  }

  private async names(tx: TenantTx, sales: { customerId: string; unitId: string }[]) {
    const customers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: sales.map((s) => s.customerId) } },
          select: { id: true, nameAr: true, phone: true },
        })
      ).map((c) => [c.id, c]),
    );
    const units = await tx.reUnit.findMany({
      where: { id: { in: sales.map((s) => s.unitId) } },
      select: { id: true, code: true, propertyId: true },
    });
    const properties = new Map(
      (
        await tx.reProperty.findMany({
          where: { id: { in: units.map((u) => u.propertyId) } },
          select: { id: true, name: true },
        })
      ).map((p) => [p.id, p.name]),
    );
    const unit = new Map(
      units.map((u) => [u.id, { code: u.code, property: properties.get(u.propertyId) ?? '' }]),
    );
    return { customers, unit };
  }

  private async summaries(
    tx: TenantTx,
    sales: Awaited<ReturnType<TenantTx['reSale']['findMany']>>,
  ) {
    const plans = await this.plans(tx, sales);
    const { customers, unit } = await this.names(tx, sales);
    return sales.map((s) => {
      const plan = plans.get(s.id)!;
      return {
        id: s.id,
        number: s.number,
        branchId: s.branchId,
        buyer: customers.get(s.customerId)?.nameAr ?? '',
        phone: customers.get(s.customerId)?.phone ?? null,
        property: unit.get(s.unitId)?.property ?? '',
        unit: unit.get(s.unitId)?.code ?? '',
        date: iso(s.date),
        price: s.price.toFixed(),
        paid: plan.received,
        credited: plan.credited,
        cancelled: plan.cancelled,
        invoiceId: s.invoiceId,
        externalNo: s.externalNo,
        notes: s.notes,
        installments: plan.rows,
      };
    });
  }

  async list(tx: TenantTx, scope: BranchScope) {
    const sales = await tx.reSale.findMany({
      where: branchWhere(scope),
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return this.summaries(tx, sales);
  }

  async get(tx: TenantTx, scope: BranchScope, id: string) {
    const s = await tx.reSale.findUnique({ where: { id } });
    if (!s || !inBranchScope(scope, s.branchId)) {
      throw new NotFoundException({ code: 'SALE_NOT_FOUND' });
    }
    return (await this.summaries(tx, [s]))[0]!;
  }

  /** Instalments of sales still owed and due by `days` from today, as the leases' are listed. */
  async due(tx: TenantTx, ctx: Ctx, scope: BranchScope, days: number) {
    const today = await companyDay(tx, ctx.tenantId);
    const horizon = iso(new Date(toDate(today).getTime() + days * 86_400_000));
    const ids = await tx.installment.findMany({
      where: { source: 'sale', dueDate: { lte: toDate(horizon) }, ...branchWhere(scope) },
      select: { sourceId: true },
      distinct: ['sourceId'],
    });
    const sales = await tx.reSale.findMany({ where: { id: { in: ids.map((i) => i.sourceId) } } });
    return (await this.summaries(tx, sales)).flatMap((s) =>
      s.cancelled
        ? []
        : s.installments
            .filter((r) => r.dueDate <= horizon && compare(r.paid, r.amount) < 0)
            .map((r) => ({
              id: r.id,
              saleId: s.id,
              invoiceId: s.invoiceId,
              number: s.number,
              branchId: s.branchId,
              tenant: s.buyer,
              phone: s.phone,
              property: s.property,
              unit: s.unit,
              seq: r.seq,
              dueDate: r.dueDate,
              amount: r.amount,
              open: sub(r.amount, r.paid),
              overdue: r.dueDate < today,
            })),
    );
  }

  /** Takes money for an instalment: a receipt on the sale's invoice. */
  async collect(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    installmentId: string,
    input: SaleCollectInput,
  ) {
    const row = await tx.installment.findUniqueOrThrow({ where: { id: installmentId } });
    await tx.$executeRaw`SELECT 1 FROM re_sales WHERE id = ${row.sourceId}::uuid FOR UPDATE`;
    const sale = await this.get(tx, scope, row.sourceId);
    const earlier = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: { id: true, amount: true, allocations: { select: { invoiceId: true } } },
    });
    if (earlier) {
      if (
        compare(earlier.amount.toFixed(), input.amount) !== 0 ||
        !earlier.allocations.some((a) => a.invoiceId === sale.invoiceId)
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id };
    }
    if (sale.cancelled) throw new ConflictException({ code: 'INSTALLMENT_CANCELLED' });
    await requireExact(tx, input.amount);
    const asked = sale.installments.find((r) => r.id === installmentId)!;
    const open = sub(asked.amount, asked.paid);
    if (compare(input.amount, '0') <= 0 || compare(input.amount, open) > 0) {
      throw new ConflictException({ code: 'AMOUNT_ABOVE_DUE', open });
    }
    const accounts = await receivingAccounts(tx, desk(sale.branchId), input.accountId);
    if (!accounts.some((a) => a.isActive)) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const receipt = await this.receipts.create(tx, ctx, desk(sale.branchId), {
      requestId: input.requestId,
      customerId: row.customerId,
      branchId: sale.branchId,
      accountId: input.accountId,
      date: toDate(input.date ?? (await companyDay(tx, ctx.tenantId))),
      amount: input.amount,
      reference: sale.number,
      allocations: [{ invoiceId: sale.invoiceId, amount: input.amount }],
    });
    return { id: receipt.id };
  }
}
