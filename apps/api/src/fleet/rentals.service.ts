// Car rental: book a car for some days, hand it over, take it back and bill it.
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { createRefund, refundedFrom } from '../accounting/refunds.js';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { liveInvoices } from '../projects/billed.js';
import { requireExact } from '../real-estate/common.js';
import { isDuplicate, type Ctx } from '../restaurant/common.js';
import { nextSalesNumber } from '../sales/posting.js';
import { ReceiptService, receivingAccounts } from '../sales/receipt.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { audit, deskScope, findVehicle, iso, isoOrNull, requireBranch } from './common.js';

const DAY = 24 * 60 * 60 * 1000;
const plusDays = (d: Date, n: number): Date => new Date(d.getTime() + n * DAY);
const daysBetween = (from: Date, to: Date): number =>
  Math.round((to.getTime() - from.getTime()) / DAY);
const MAX_DAYS = 365;

export interface RentalInput {
  vehicleId: string;
  customerId: string;
  startDate: string;
  endDate: string;
  dailyRate: string;
  taxCodeId: string;
  kmPerDay?: number | null;
  extraKmPrice?: string;
  notes?: string | null;
}
export interface HandOverInput {
  renterName: string;
  renterIdNumber: string;
  licenseNumber: string;
  licenseExpiry: string;
  kmOut: number;
}
export interface ReturnInput {
  returnDate: string;
  kmIn: number;
  /** The whole bill the desk was shown; refused if it changed since. */
  total: string;
  accountId?: string;
  amount: string;
  /** The rest stays on the customer's account. */
  onAccount?: boolean;
}
export interface MoneyInput {
  requestId: string;
  accountId: string;
  amount: string;
}

export interface RentalBill {
  days: number;
  rent: string;
  extraKm: number;
  extraKmAmount: string;
  charges: string;
  total: string;
}

@Injectable()
export class RentalsService {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
    private readonly journal: JournalService,
  ) {}

  private async today(tx: TenantTx, ctx: Ctx): Promise<Date> {
    return toDate(await companyDay(tx, ctx.tenantId));
  }

  private async lock(tx: TenantTx, scope: BranchScope, id: string) {
    await tx.$executeRaw`SELECT 1 FROM fl_rentals WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.flRental.findUnique({ where: { id } });
    if (!r) throw new NotFoundException({ code: 'RENTAL_NOT_FOUND' });
    requireBranch(scope, r.branchId, 'RENTAL_NOT_FOUND');
    return r;
  }

  private async lockVehicle(tx: TenantTx, scope: BranchScope, id: string) {
    await tx.$executeRaw`SELECT 1 FROM fl_vehicles WHERE id = ${id}::uuid FOR UPDATE`;
    return findVehicle(tx, scope, id);
  }

  /** Booked and running rentals that hold the vehicle over [start, end). */
  private async taken(
    tx: TenantTx,
    vehicleIds: string[],
    start: Date,
    end: Date,
    today: Date,
    except?: string,
  ): Promise<Set<string>> {
    const rows = await tx.flRental.findMany({
      where: {
        vehicleId: { in: vehicleIds },
        status: { in: ['booked', 'active'] },
        startDate: { lt: end },
        ...(except ? { id: { not: except } } : {}),
      },
      select: { vehicleId: true, status: true, endDate: true },
    });
    return new Set(
      rows
        .filter((r) => {
          // A car not yet back still holds today.
          const until =
            r.status === 'active' && r.endDate <= today ? plusDays(today, 1) : r.endDate;
          return until > start;
        })
        .map((r) => r.vehicleId),
    );
  }

  private period(start: Date, end: Date): void {
    const days = daysBetween(start, end);
    if (days < 1 || days > MAX_DAYS) throw new BadRequestException({ code: 'DATES_INVALID' });
  }

  private async expectParty(tx: TenantTx, customerId: string, taxCodeId: string): Promise<void> {
    const customer = await tx.customer.findUnique({
      where: { id: customerId },
      select: { isActive: true },
    });
    if (!customer?.isActive) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
    const tax = await tx.taxCode.findUnique({
      where: { id: taxCodeId },
      select: { isActive: true },
    });
    if (!tax?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
  }

  async availability(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    q: { startDate: string; endDate: string; except?: string },
  ) {
    const start = toDate(q.startDate);
    const end = toDate(q.endDate);
    this.period(start, end);
    const vehicles = await tx.flVehicle.findMany({
      where: { status: 'active', ...branchWhere(scope) },
      orderBy: { plate: 'asc' },
    });
    const taken = await this.taken(
      tx,
      vehicles.map((v) => v.id),
      start,
      end,
      await this.today(tx, ctx),
      q.except,
    );
    return vehicles
      .filter((v) => !taken.has(v.id))
      .map((v) => ({
        id: v.id,
        plate: v.plate,
        name: v.name,
        dailyRate: v.dailyRate?.toFixed() ?? null,
      }));
  }

  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: RentalInput) {
    // Two desks booking one car queue on the car, so both cannot pass the check.
    const vehicle = await this.lockVehicle(tx, scope, input.vehicleId);
    if (vehicle.status !== 'active') throw new ConflictException({ code: 'VEHICLE_OUT' });
    await this.expectParty(tx, input.customerId, input.taxCodeId);
    await requireExact(tx, input.dailyRate);
    const start = toDate(input.startDate);
    const end = toDate(input.endDate);
    this.period(start, end);
    const today = await this.today(tx, ctx);
    if (start < today) throw new BadRequestException({ code: 'START_PAST' });
    if ((await this.taken(tx, [vehicle.id], start, end, today)).size) {
      throw new ConflictException({ code: 'VEHICLE_TAKEN' });
    }
    // Found out now rather than at return, when the desk cannot fix it.
    if (!(await tx.salesSettings.count())) {
      throw new ConflictException({ code: 'SALES_SETTINGS_MISSING' });
    }
    if (!(await tx.warehouse.count({ where: { branchId: vehicle.branchId, isActive: true } }))) {
      throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
    }
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: vehicle.branchId },
      select: { code: true },
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      vehicle.branchId,
      branch.code,
      'RNT',
      start.getUTCFullYear(),
    );
    const rental = await tx.flRental.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: vehicle.branchId,
        number,
        vehicleId: vehicle.id,
        customerId: input.customerId,
        startDate: start,
        endDate: end,
        dailyRate: input.dailyRate,
        taxCodeId: input.taxCodeId,
        kmPerDay: input.kmPerDay ?? null,
        extraKmPrice: input.extraKmPrice ?? '0',
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'rental.create', 'fl_rental', rental.id, { number });
    return { id: rental.id, number };
  }

  /** Dates and price change while booked; a running rental can only be given a new return date. */
  async change(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    patch: {
      startDate?: string;
      endDate?: string;
      dailyRate?: string;
      kmOut?: number;
      notes?: string | null;
    },
  ): Promise<void> {
    const r = await this.lock(tx, scope, id);
    if (r.status !== 'booked' && r.status !== 'active') {
      throw new ConflictException({ code: 'RENTAL_CLOSED' });
    }
    if (r.status === 'active' && (patch.startDate || patch.dailyRate)) {
      throw new ConflictException({ code: 'ALREADY_OUT' });
    }
    const vehicle = await this.lockVehicle(tx, scope, r.vehicleId);
    // A hand-over reading typed wrong is put right while the car is out.
    if (patch.kmOut !== undefined && r.status !== 'active') {
      throw new ConflictException({ code: 'NOT_OUT' });
    }
    if (patch.kmOut !== undefined && vehicle.odometer === r.kmOut) {
      await tx.flVehicle.update({
        where: { id: vehicle.id },
        data: { odometer: patch.kmOut },
        select: { id: true },
      });
    }
    const start = patch.startDate ? toDate(patch.startDate) : r.startDate;
    const end = patch.endDate ? toDate(patch.endDate) : r.endDate;
    this.period(start, end);
    const today = await this.today(tx, ctx);
    if (patch.startDate && start < today) throw new BadRequestException({ code: 'START_PAST' });
    if (patch.startDate || patch.endDate) {
      if ((await this.taken(tx, [r.vehicleId], start, end, today, id)).size) {
        throw new ConflictException({ code: 'VEHICLE_TAKEN' });
      }
    }
    if (patch.dailyRate) await requireExact(tx, patch.dailyRate);
    await tx.flRental.update({
      where: { id },
      data: {
        startDate: start,
        endDate: end,
        dailyRate: patch.dailyRate,
        kmOut: patch.kmOut,
        notes: patch.notes,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'rental.update', 'fl_rental', id, {
      endDate: iso(end),
      ...(patch.kmOut !== undefined ? { kmOut: { from: r.kmOut, to: patch.kmOut } } : {}),
    });
  }

  async handOver(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: HandOverInput,
  ): Promise<void> {
    const r = await this.lock(tx, scope, id);
    if (r.status !== 'booked') throw new ConflictException({ code: 'RENTAL_CLOSED' });
    const today = await this.today(tx, ctx);
    if (today < r.startDate) throw new ConflictException({ code: 'HAND_OVER_EARLY' });
    if (today >= r.endDate) throw new ConflictException({ code: 'HAND_OVER_LATE' });
    if (toDate(input.licenseExpiry) < today) {
      throw new BadRequestException({ code: 'LICENSE_EXPIRED' });
    }
    const vehicle = await this.lockVehicle(tx, scope, r.vehicleId);
    if (vehicle.status !== 'active') throw new ConflictException({ code: 'VEHICLE_OUT' });
    if (await tx.flTrip.count({ where: { vehicleId: vehicle.id, status: 'started' } })) {
      throw new ConflictException({ code: 'VEHICLE_ON_ROAD' });
    }
    if (input.kmOut < vehicle.odometer) {
      throw new BadRequestException({ code: 'ODOMETER_BACKWARDS' });
    }
    try {
      await tx.flRental.update({
        where: { id },
        data: {
          status: 'active',
          renterName: input.renterName,
          renterIdNumber: input.renterIdNumber,
          licenseNumber: input.licenseNumber,
          licenseExpiry: toDate(input.licenseExpiry),
          kmOut: input.kmOut,
        },
        select: { id: true },
      });
    } catch (err) {
      // The car is still out with the previous renter.
      if (isDuplicate(err)) throw new ConflictException({ code: 'VEHICLE_NOT_BACK' });
      throw err;
    }
    if (input.kmOut > vehicle.odometer) {
      await tx.flVehicle.update({
        where: { id: vehicle.id },
        data: { odometer: input.kmOut },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'rental.hand_over', 'fl_rental', id);
  }

  async cancel(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string): Promise<void> {
    const r = await this.lock(tx, scope, id);
    if (r.status !== 'booked') throw new ConflictException({ code: 'RENTAL_CLOSED' });
    const money = add('0', ...(await this.held(tx, id)).map((h) => h.left));
    // Money taken is given back first, so none is left behind a cancelled booking.
    if (compare(money, '0') > 0) throw new ConflictException({ code: 'DEPOSIT_HELD' });
    await tx.flRental.update({
      where: { id },
      data: { status: 'cancelled' },
      select: { id: true },
    });
    await audit(tx, ctx, 'rental.cancel', 'fl_rental', id);
  }

  async addCharge(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: { description: string; amount: string },
  ) {
    const r = await this.lock(tx, scope, id);
    if (r.status !== 'active') throw new ConflictException({ code: 'NOT_OUT' });
    await requireExact(tx, input.amount);
    const charge = await tx.flRentalCharge.create({
      data: { tenantId: ctx.tenantId, rentalId: id, createdBy: ctx.userId, ...input },
      select: { id: true },
    });
    await audit(tx, ctx, 'rental.charge', 'fl_rental', id, { amount: input.amount });
    return charge;
  }

  async voidCharge(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    chargeId: string,
  ): Promise<void> {
    const r = await this.lock(tx, scope, id);
    if (r.status !== 'active') throw new ConflictException({ code: 'NOT_OUT' });
    const changed = await tx.flRentalCharge.updateMany({
      where: { id: chargeId, rentalId: id, voided: false },
      data: { voided: true },
    });
    if (!changed.count) throw new NotFoundException({ code: 'CHARGE_NOT_FOUND' });
    await audit(tx, ctx, 'rental.charge_void', 'fl_rental', id);
  }

  /** What the rental comes to if the car is back on `returned` showing `kmIn`. */
  async bill(
    tx: TenantTx,
    r: {
      id: string;
      startDate: Date;
      dailyRate: { toFixed(): string };
      kmPerDay: number | null;
      extraKmPrice: { toFixed(): string };
      kmOut: number | null;
    },
    returned: Date,
    kmIn: number | null,
  ): Promise<RentalBill> {
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const round = (v: string) => roundToCurrency(v, baseCurrency);
    const days = Math.max(1, daysBetween(r.startDate, returned));
    const rent = round(mul(r.dailyRate.toFixed(), String(days)));
    const driven = kmIn !== null && r.kmOut !== null ? kmIn - r.kmOut : 0;
    const extraKm = r.kmPerDay ? Math.max(0, driven - r.kmPerDay * days) : 0;
    const extraKmAmount = round(mul(r.extraKmPrice.toFixed(), String(extraKm)));
    const rows = await tx.flRentalCharge.findMany({ where: { rentalId: r.id, voided: false } });
    const charges = add('0', ...rows.map((c) => round(c.amount.toFixed())));
    return {
      days,
      rent,
      extraKm,
      extraKmAmount,
      charges,
      total: add(rent, extraKmAmount, charges),
    };
  }

  async quote(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    q: { returnDate: string; kmIn: number },
  ) {
    const r = await this.lock(tx, scope, id);
    if (r.status !== 'active') throw new ConflictException({ code: 'NOT_OUT' });
    const returned = await this.expectReturn(tx, ctx, r, q);
    const bill = await this.bill(tx, r, returned, q.kmIn);
    const deposits = add('0', ...(await this.held(tx, id)).map((h) => h.left));
    return { ...bill, deposits };
  }

  private async expectReturn(
    tx: TenantTx,
    ctx: Ctx,
    r: { startDate: Date; kmOut: number | null },
    input: { returnDate: string; kmIn: number },
  ): Promise<Date> {
    const returned = toDate(input.returnDate);
    if (returned < r.startDate || returned > (await this.today(tx, ctx))) {
      throw new BadRequestException({ code: 'DATES_INVALID' });
    }
    if (input.kmIn < (r.kmOut ?? 0)) throw new BadRequestException({ code: 'ODOMETER_BACKWARDS' });
    return returned;
  }

  /** Each receipt taken for this rental, with what is left of it. */
  private async held(tx: TenantTx, rentalId: string) {
    const rows = await tx.flPayment.findMany({
      where: { rentalId },
      orderBy: { createdAt: 'asc' },
      select: {
        receipt: {
          select: {
            id: true,
            number: true,
            date: true,
            amount: true,
            customerId: true,
            reversal: { select: { id: true } },
            allocations: { select: { invoiceId: true, amount: true } },
          },
        },
      },
    });
    const list = [];
    for (const { receipt: r } of rows) {
      const used = add('0', ...r.allocations.map((a) => a.amount.toFixed()));
      const left = r.reversal
        ? '0'
        : sub(sub(r.amount.toFixed(), used), await refundedFrom(tx, { receiptId: r.id }));
      list.push({
        receiptId: r.id,
        number: r.number,
        date: iso(r.date),
        amount: r.amount.toFixed(),
        left,
        reversed: !!r.reversal,
        customerId: r.customerId,
      });
    }
    return list;
  }

  private async owed(tx: TenantTx, invoiceId: string | null): Promise<string> {
    if (!invoiceId || !(await liveInvoices(tx, [invoiceId])).size) return '0';
    const [open] = await this.receipts.openInvoices(tx, { kind: 'company' }, null, [invoiceId]);
    return open?.open ?? '0';
  }

  private async rentalItem(tx: TenantTx, ctx: Ctx): Promise<string> {
    await tx.$executeRaw`
      INSERT INTO fl_settings (tenant_id) VALUES (${ctx.tenantId}::uuid) ON CONFLICT DO NOTHING`;
    await tx.$executeRaw`SELECT 1 FROM fl_settings WHERE tenant_id = ${ctx.tenantId}::uuid FOR UPDATE`;
    const s = await tx.flSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
    if (s.rentalItemId) return s.rentalItemId;
    let sku = 'CAR-RENT';
    for (let n = 2; await tx.item.count({ where: { sku } }); n++) sku = `CAR-RENT-${n}`;
    const item = await tx.item.create({
      data: {
        tenantId: ctx.tenantId,
        sku,
        nameAr: 'تأجير سيارة',
        nameEn: 'Car rental',
        baseUnit: 'يوم',
        isStocked: false,
      },
      select: { id: true },
    });
    await tx.flSettings.update({
      where: { tenantId: ctx.tenantId },
      data: { rentalItemId: item.id },
      select: { tenantId: true },
    });
    return item.id;
  }

  /**
   * The car is back: one invoice for the days, extra kilometres and charges, the money held set
   * against it, the rest taken now or left on account. Money held above the bill stays held until
   * it is given back. A fine that arrives later is billed outside the rental.
   */
  async returnCar(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: ReturnInput) {
    const r = await this.lock(tx, scope, id);
    if (r.status !== 'active') throw new ConflictException({ code: 'NOT_OUT' });
    const returned = await this.expectReturn(tx, ctx, r, input);
    const bill = await this.bill(tx, r, returned, input.kmIn);
    if (compare(input.total, bill.total) !== 0) {
      throw new ConflictException({ code: 'RENTAL_CHANGED' });
    }
    if (compare(input.amount, '0') < 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    // Desks billing one customer queue on the customer.
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${r.customerId}::uuid FOR UPDATE`;
    const held = (await this.held(tx, id)).filter((h) => h.customerId === r.customerId);
    const deposits = add('0', ...held.map((h) => h.left));
    const vehicle = await this.lockVehicle(tx, scope, r.vehicleId);
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: r.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
    const itemId = await this.rentalItem(tx, ctx);
    const desk = deskScope(r.branchId);
    const today = await this.today(tx, ctx);
    const line = (description: string, qty: string, unitPrice: string) => ({
      itemId,
      description,
      qty,
      unitPrice,
      priceIncludesTax: true as const,
      taxCodeId: r.taxCodeId,
    });
    const charges = await tx.flRentalCharge.findMany({
      where: { rentalId: id, voided: false },
      orderBy: { createdAt: 'asc' },
    });
    const doc = await this.invoices.createDraft(tx, ctx, desk, {
      customerId: r.customerId,
      warehouseId: warehouse.id,
      date: today,
      memo: `تأجير ${r.number}، ${vehicle.plate}`,
      lines: [
        line(`إيجار ${vehicle.plate} ${vehicle.name}`, String(bill.days), r.dailyRate.toFixed()),
        ...(isZero(bill.extraKmAmount)
          ? []
          : [line('كيلومترات زيادة', String(bill.extraKm), r.extraKmPrice.toFixed())]),
        ...charges.map((c) => line(c.description, '1', c.amount.toFixed())),
      ],
    });
    const { total } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: doc.id },
      select: { total: true },
    });
    const invoiceTotal = total.toFixed();
    const fromDeposits = compare(deposits, invoiceTotal) > 0 ? invoiceTotal : deposits;
    const rest = sub(invoiceTotal, fromDeposits);
    if (
      compare(input.amount, rest) > 0 ||
      (!input.onAccount && compare(input.amount, rest) !== 0)
    ) {
      throw new ConflictException({ code: 'RENTAL_CHANGED' });
    }
    const posted = await this.invoices.postOrSubmit(
      tx,
      ctx,
      desk,
      doc.id,
      // What stays on account counts against the credit limit; deposits are in the balance.
      compare(input.amount, rest) < 0 ? input.amount : add(fromDeposits, input.amount),
    );
    if (posted.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NEEDS_APPROVAL' });
    let remaining = fromDeposits;
    for (const h of held) {
      const part = compare(h.left, remaining) > 0 ? remaining : h.left;
      if (compare(part, '0') <= 0) continue;
      await this.receipts.allocate(tx, ctx, desk, h.receiptId, [
        { invoiceId: doc.id, amount: part },
      ]);
      remaining = sub(remaining, part);
    }
    if (compare(input.amount, '0') > 0) {
      if (!input.accountId) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      await this.receipts.create(tx, ctx, desk, {
        requestId: randomUUID(),
        customerId: r.customerId,
        branchId: r.branchId,
        accountId: input.accountId,
        date: today,
        amount: input.amount,
        allocations: [{ invoiceId: doc.id, amount: input.amount }],
      });
    }
    await tx.flRental.update({
      where: { id },
      data: { status: 'returned', returnedOn: returned, kmIn: input.kmIn, invoiceId: doc.id },
      select: { id: true },
    });
    if (input.kmIn > vehicle.odometer) {
      await tx.flVehicle.update({
        where: { id: vehicle.id },
        data: { odometer: input.kmIn },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'rental.return', 'fl_rental', id, {
      invoiceId: doc.id,
      total: invoiceTotal,
      paid: input.amount,
    });
    return { invoiceId: doc.id };
  }

  async takePayment(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: MoneyInput) {
    const r = await this.lock(tx, scope, id);
    const sent = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: { flPayments: { select: { rentalId: true } } },
    });
    if (sent && sent.flPayments[0]?.rentalId !== id) {
      throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    }
    if (!sent && r.status !== 'booked' && r.status !== 'active') {
      throw new ConflictException({ code: 'RENTAL_CLOSED' });
    }
    const receipt = await this.receipts.create(tx, ctx, deskScope(r.branchId), {
      requestId: input.requestId,
      customerId: r.customerId,
      branchId: r.branchId,
      accountId: input.accountId,
      date: await this.today(tx, ctx),
      amount: input.amount,
      memo: `تأمين أو دفعة، تأجير ${r.number}`,
      allocations: [],
    });
    if (!sent) {
      await tx.flPayment.create({
        data: { tenantId: ctx.tenantId, rentalId: id, receiptId: receipt.id },
        select: { id: true },
      });
      await audit(tx, ctx, 'rental.payment', 'fl_rental', id, {
        receiptId: receipt.id,
        amount: input.amount,
      });
    }
    return { receiptId: receipt.id, number: receipt.number };
  }

  /** Gives back what is left of one payment, from that receipt alone. */
  async refundPayment(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    receiptId: string,
    input: MoneyInput,
  ) {
    const r = await this.lock(tx, scope, id);
    const p = await tx.flPayment.findFirst({
      where: { rentalId: id, receiptId },
      select: { receipt: { select: { customerId: true } } },
    });
    if (!p) throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
    const desk = deskScope(r.branchId);
    const refund = await createRefund(
      tx,
      this.journal,
      ctx,
      desk,
      'customer',
      {
        requestId: input.requestId,
        partyId: p.receipt.customerId,
        branchId: r.branchId,
        accountId: input.accountId,
        date: await companyDay(tx, ctx.tenantId),
        amount: input.amount,
        memo: `رد دفعة، تأجير ${r.number}`,
      },
      await receivingAccounts(tx, desk),
      receiptId,
    );
    await audit(tx, ctx, 'rental.refund', 'fl_rental', id, { receiptId, amount: input.amount });
    return refund;
  }

  /** Money for a rental already returned, against its invoice. */
  async collect(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: MoneyInput) {
    const r = await this.lock(tx, scope, id);
    if (r.status !== 'returned' || !r.invoiceId) throw new ConflictException({ code: 'NOT_BACK' });
    const sent = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: {
        id: true,
        number: true,
        allocations: { select: { invoiceId: true, amount: true } },
      },
    });
    if (sent) {
      const part = sent.allocations.find((a) => a.invoiceId === r.invoiceId);
      if (!part || compare(part.amount.toFixed(), input.amount) !== 0) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { receiptId: sent.id, number: sent.number };
    }
    const owed = await this.owed(tx, r.invoiceId);
    if (compare(input.amount, '0') <= 0 || compare(input.amount, owed) > 0) {
      throw new ConflictException({ code: 'RENTAL_CHANGED' });
    }
    const receipt = await this.receipts.create(tx, ctx, deskScope(r.branchId), {
      requestId: input.requestId,
      customerId: r.customerId,
      branchId: r.branchId,
      accountId: input.accountId,
      date: await this.today(tx, ctx),
      amount: input.amount,
      allocations: [{ invoiceId: r.invoiceId, amount: input.amount }],
    });
    await audit(tx, ctx, 'rental.collect', 'fl_rental', id, { amount: input.amount });
    return { receiptId: receipt.id, number: receipt.number };
  }

  async list(tx: TenantTx, scope: BranchScope, q: { open?: boolean }) {
    const rows = await tx.flRental.findMany({
      where: {
        ...branchWhere(scope),
        ...(q.open ? { status: { in: ['booked', 'active'] } } : {}),
      },
      orderBy: q.open
        ? [{ startDate: 'asc' }, { number: 'asc' }]
        : [{ startDate: 'desc' }, { number: 'desc' }],
      // Cars still to hand over or take back are never cut off.
      take: q.open ? undefined : 300,
    });
    const [vehicles, customers] = await Promise.all([
      tx.flVehicle.findMany({
        where: { id: { in: rows.map((r) => r.vehicleId) } },
        select: { id: true, plate: true },
      }),
      tx.customer.findMany({
        where: { id: { in: rows.map((r) => r.customerId) } },
        select: { id: true, nameAr: true },
      }),
    ]);
    const plate = new Map(vehicles.map((v) => [v.id, v.plate]));
    const customer = new Map(customers.map((c) => [c.id, c.nameAr]));
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      plate: plate.get(r.vehicleId) ?? '',
      customer: customer.get(r.customerId) ?? '',
      startDate: iso(r.startDate),
      endDate: iso(r.endDate),
      dailyRate: r.dailyRate.toFixed(),
    }));
  }

  async get(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, idScope: BranchScope) {
    const r = await tx.flRental.findUnique({ where: { id } });
    if (!r) throw new NotFoundException({ code: 'RENTAL_NOT_FOUND' });
    requireBranch(scope, r.branchId, 'RENTAL_NOT_FOUND');
    const fullIds = idScope.kind === 'company' || idScope.ids.has(r.branchId);
    const [vehicle, customer, charges, payments, invoice] = await Promise.all([
      tx.flVehicle.findUniqueOrThrow({ where: { id: r.vehicleId } }),
      tx.customer.findUniqueOrThrow({
        where: { id: r.customerId },
        select: { nameAr: true, phone: true },
      }),
      tx.flRentalCharge.findMany({
        where: { rentalId: id, voided: false },
        orderBy: { createdAt: 'asc' },
      }),
      this.held(tx, id),
      r.invoiceId
        ? tx.salesInvoice.findUnique({
            where: { id: r.invoiceId },
            select: { number: true, total: true },
          })
        : null,
    ]);
    return {
      id: r.id,
      number: r.number,
      status: r.status,
      branchId: r.branchId,
      today: iso(await this.today(tx, ctx)),
      plate: vehicle.plate,
      vehicle: vehicle.name,
      odometer: vehicle.odometer,
      customer: customer.nameAr,
      phone: customer.phone,
      startDate: iso(r.startDate),
      endDate: iso(r.endDate),
      dailyRate: r.dailyRate.toFixed(),
      kmPerDay: r.kmPerDay,
      extraKmPrice: r.extraKmPrice.toFixed(),
      renterName: r.renterName,
      // Whoever only reads sees the end of the number.
      renterIdNumber:
        r.renterIdNumber && !fullIds ? `••••${r.renterIdNumber.slice(-4)}` : r.renterIdNumber,
      licenseNumber:
        r.licenseNumber && !fullIds ? `••••${r.licenseNumber.slice(-4)}` : r.licenseNumber,
      licenseExpiry: isoOrNull(r.licenseExpiry),
      kmOut: r.kmOut,
      kmIn: r.kmIn,
      returnedOn: isoOrNull(r.returnedOn),
      notes: r.notes,
      charges: charges.map((c) => ({
        id: c.id,
        description: c.description,
        amount: c.amount.toFixed(),
      })),
      payments: payments.map(({ receiptId, number, date, amount, left, reversed }) => ({
        receiptId,
        number,
        date,
        amount,
        left,
        reversed,
      })),
      deposits: add('0', ...payments.map((p) => p.left)),
      invoiceId: r.invoiceId,
      invoiceNumber: invoice?.number ?? null,
      invoiceTotal: invoice?.total.toFixed() ?? null,
      owed: await this.owed(tx, r.invoiceId),
    };
  }
}
