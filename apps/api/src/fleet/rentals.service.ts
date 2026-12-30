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
import { blockedVehicles, expectNotInService } from './upkeep.service.js';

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
  /** Left out: the car's own prices. */
  weeklyRate?: string | null;
  monthlyRate?: string | null;
  lateHourRate?: string | null;
  returnBranchId?: string | null;
  dropoffFee?: string;
  notes?: string | null;
}
export interface HandOverInput {
  renterName: string;
  renterIdNumber: string;
  licenseNumber: string;
  licenseExpiry: string;
  kmOut: number;
  pickupTime?: string;
  /** Eighths of a tank, and what was already on the car. */
  fuelOut?: number;
  conditionOut?: string | null;
  extraDriver?: { name: string; licenseNumber: string; licenseExpiry: string } | null;
}
export interface ReturnInput {
  returnDate: string;
  returnTime?: string;
  /** Left out: the branch agreed at booking, else the car's own. */
  returnBranchId?: string;
  fuelIn?: number;
  conditionIn?: string | null;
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
  /** A fine's invoice of this rental; left out, the rental's own. */
  invoiceId?: string;
}
export interface FineInput {
  requestId: string;
  description: string;
  amount: string;
  fineDate: string;
  taxCodeId?: string;
  /** Set what is still held against it first. */
  useDeposit?: boolean;
}

export interface RentPart {
  unit: 'month' | 'week' | 'day';
  qty: number;
  price: string;
}
export interface RentalBill {
  days: number;
  parts: RentPart[];
  rent: string;
  lateHours: number;
  lateAmount: string;
  dropoffFee: string;
  extraKm: number;
  extraKmAmount: string;
  charges: string;
  total: string;
}

/** Half a day, a week or a month: hours past the agreed time are free for this long. */
const GRACE_HOURS = 1;
const MONTH = 30;

/**
 * Days billed and hours late. With a pick-up and a return time the clock runs in whole days of 24
 * hours from the hand-over time on the first day; without them, the dates alone count.
 */
export function duration(
  start: Date,
  returned: Date,
  pickupTime: string | null,
  returnTime: string | null | undefined,
): { days: number; lateHours: number } {
  const whole = daysBetween(start, returned);
  if (!pickupTime || !returnTime) return { days: Math.max(1, whole), lateHours: 0 };
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const total = whole * 24 * 60 + minutes(returnTime) - minutes(pickupTime);
  const days = Math.max(1, Math.floor(total / (24 * 60)));
  const over = (total - days * 24 * 60) / 60;
  return { days, lateHours: over > GRACE_HOURS ? Math.ceil(over) : 0 };
}

/** The cheapest way the price list writes the days: months, then weeks, then days. */
export function rentParts(
  days: number,
  daily: string,
  weekly: string | null,
  monthly: string | null,
): RentPart[] {
  const cost = (parts: RentPart[]) => add('0', ...parts.map((p) => mul(p.price, String(p.qty))));
  const cheaper = (a: RentPart[], b: RentPart[]) => (compare(cost(b), cost(a)) <= 0 ? b : a);
  const short = (n: number): RentPart[] => {
    const parts: RentPart[] = [];
    const weeks = weekly ? Math.floor(n / 7) : 0;
    const rest = n - weeks * 7;
    if (weeks) parts.push({ unit: 'week', qty: weeks, price: weekly! });
    if (rest) parts.push({ unit: 'day', qty: rest, price: daily });
    // Six days at the day price can come to more than the week.
    if (weekly && rest) {
      return cheaper(parts, [{ unit: 'week', qty: weeks + 1, price: weekly }]);
    }
    return parts;
  };
  if (!monthly) return short(days);
  const months = Math.floor(days / MONTH);
  const rest = days - months * MONTH;
  const whole: RentPart[] = months ? [{ unit: 'month', qty: months, price: monthly }] : [];
  if (!rest) return whole;
  return cheaper([...whole, ...short(rest)], [{ unit: 'month', qty: months + 1, price: monthly }]);
}

const time = (d: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(d);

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
    const inService = await blockedVehicles(tx, vehicleIds, start, end);
    const held = new Set(
      rows
        .filter((r) => {
          // A car not yet back still holds today.
          const until =
            r.status === 'active' && r.endDate <= today ? plusDays(today, 1) : r.endDate;
          return until > start;
        })
        .map((r) => r.vehicleId),
    );
    return new Set([...held, ...inService]);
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
        weeklyRate: v.weeklyRate?.toFixed() ?? null,
        monthlyRate: v.monthlyRate?.toFixed() ?? null,
        lateHourRate: v.lateHourRate?.toFixed() ?? null,
      }));
  }

  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: RentalInput) {
    // Two desks booking one car queue on the car, so both cannot pass the check.
    const vehicle = await this.lockVehicle(tx, scope, input.vehicleId);
    if (vehicle.status !== 'active') throw new ConflictException({ code: 'VEHICLE_OUT' });
    await this.expectParty(tx, input.customerId, input.taxCodeId);
    const rates = {
      weeklyRate:
        input.weeklyRate === undefined ? (vehicle.weeklyRate?.toFixed() ?? null) : input.weeklyRate,
      monthlyRate:
        input.monthlyRate === undefined
          ? (vehicle.monthlyRate?.toFixed() ?? null)
          : input.monthlyRate,
      lateHourRate:
        input.lateHourRate === undefined
          ? (vehicle.lateHourRate?.toFixed() ?? null)
          : input.lateHourRate,
    };
    for (const v of [input.dailyRate, ...Object.values(rates), input.dropoffFee]) {
      if (v) await requireExact(tx, v);
    }
    await this.expectReturnBranch(tx, input.returnBranchId);
    const start = toDate(input.startDate);
    const end = toDate(input.endDate);
    this.period(start, end);
    const today = await this.today(tx, ctx);
    if (start < today) throw new BadRequestException({ code: 'START_PAST' });
    const leaving = await tx.flRental.count({
      where: {
        vehicleId: vehicle.id,
        status: { in: ['booked', 'active'] },
        AND: [{ returnBranchId: { not: null } }, { returnBranchId: { not: vehicle.branchId } }],
      },
    });
    if (leaving) throw new ConflictException({ code: 'CAR_LEAVING' });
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
        ...rates,
        returnBranchId: input.returnBranchId ?? null,
        dropoffFee: input.dropoffFee ?? '0',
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
    if (input.extraDriver && toDate(input.extraDriver.licenseExpiry) < today) {
      throw new BadRequestException({ code: 'LICENSE_EXPIRED' });
    }
    const vehicle = await this.lockVehicle(tx, scope, r.vehicleId);
    if (vehicle.status !== 'active') throw new ConflictException({ code: 'VEHICLE_OUT' });
    if (await tx.flTrip.count({ where: { vehicleId: vehicle.id, status: 'started' } })) {
      throw new ConflictException({ code: 'VEHICLE_ON_ROAD' });
    }
    await expectNotInService(tx, vehicle.id, today);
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
          handedOn: today,
          fuelOut: input.fuelOut ?? null,
          conditionOut: input.conditionOut ?? null,
          pickupTime: input.pickupTime ?? time(new Date(), await this.zone(tx, ctx)),
          extraDriverName: input.extraDriver?.name ?? null,
          extraDriverLicense: input.extraDriver?.licenseNumber ?? null,
          extraDriverLicenseExpiry: input.extraDriver
            ? toDate(input.extraDriver.licenseExpiry)
            : null,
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
    input: { description: string; amount: string; requestId?: string },
  ) {
    const r = await this.lock(tx, scope, id);
    if (input.requestId) {
      const sent = await tx.flRentalCharge.findFirst({ where: { requestId: input.requestId } });
      if (sent) {
        if (
          sent.rentalId !== id ||
          sent.description !== input.description ||
          compare(sent.amount.toFixed(), input.amount) !== 0
        ) {
          throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
        }
        return { id: sent.id };
      }
    }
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
      weeklyRate: { toFixed(): string } | null;
      monthlyRate: { toFixed(): string } | null;
      lateHourRate: { toFixed(): string } | null;
      pickupTime: string | null;
      dropoffFee: { toFixed(): string };
      kmPerDay: number | null;
      extraKmPrice: { toFixed(): string };
      kmOut: number | null;
    },
    returned: Date,
    kmIn: number | null,
    returnTime?: string | null,
    otherBranch = false,
  ): Promise<RentalBill> {
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const round = (v: string) => roundToCurrency(v, baseCurrency);
    const clock = duration(r.startDate, returned, r.pickupTime, returnTime);
    let { days, lateHours } = clock;
    const daily = r.dailyRate.toFixed();
    const partsOf = (n: number) =>
      rentParts(n, daily, r.weeklyRate?.toFixed() ?? null, r.monthlyRate?.toFixed() ?? null);
    const costOf = (list: RentPart[]) =>
      add('0', ...list.map((p) => round(mul(p.price, String(p.qty)))));
    let lateAmount = '0';
    if (lateHours && r.lateHourRate) {
      lateAmount = round(mul(r.lateHourRate.toFixed(), String(lateHours)));
      // Never more than what one more day would have added.
      const cap = sub(costOf(partsOf(days + 1)), costOf(partsOf(days)));
      if (compare(lateAmount, cap) > 0) lateAmount = cap;
    } else if (lateHours) {
      days += 1;
      lateHours = 0;
    }
    const parts = partsOf(days);
    const rent = costOf(parts);
    const driven = kmIn !== null && r.kmOut !== null ? kmIn - r.kmOut : 0;
    const extraKm = r.kmPerDay ? Math.max(0, driven - r.kmPerDay * days) : 0;
    const extraKmAmount = round(mul(r.extraKmPrice.toFixed(), String(extraKm)));
    const rows = await tx.flRentalCharge.findMany({ where: { rentalId: r.id, voided: false } });
    const charges = add('0', ...rows.map((c) => round(c.amount.toFixed())));
    // The fee agreed for another branch is owed only if the car really ends up in one.
    const dropoffFee = otherBranch ? round(r.dropoffFee.toFixed()) : '0';
    return {
      days,
      parts,
      rent,
      lateHours,
      lateAmount,
      dropoffFee,
      extraKm,
      extraKmAmount,
      charges,
      total: add(rent, lateAmount, extraKmAmount, dropoffFee, charges),
    };
  }

  private async zone(tx: TenantTx, ctx: Ctx): Promise<string> {
    const t = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { timezone: true },
    });
    return t.timezone;
  }

  private async expectReturnBranch(tx: TenantTx, branchId?: string | null): Promise<void> {
    if (!branchId) return;
    if (!(await tx.branch.count({ where: { id: branchId, isActive: true } }))) {
      throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    }
  }

  async quote(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    q: { returnDate: string; kmIn: number; returnTime?: string; returnBranchId?: string },
  ) {
    const r = await this.lock(tx, scope, id);
    if (r.status !== 'active') throw new ConflictException({ code: 'NOT_OUT' });
    const returned = await this.expectReturn(tx, ctx, r, q);
    const backTo = q.returnBranchId ?? r.returnBranchId ?? r.branchId;
    const bill = await this.bill(tx, r, returned, q.kmIn, q.returnTime, backTo !== r.branchId);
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
    const agreed = input.returnBranchId ?? r.returnBranchId ?? r.branchId;
    const bill = await this.bill(
      tx,
      r,
      returned,
      input.kmIn,
      input.returnTime,
      agreed !== r.branchId,
    );
    if (compare(input.total, bill.total) !== 0) {
      throw new ConflictException({ code: 'RENTAL_CHANGED' });
    }
    if (compare(input.amount, '0') < 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    // Desks billing one customer queue on the customer.
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${r.customerId}::uuid FOR UPDATE`;
    const held = (await this.held(tx, id)).filter((h) => h.customerId === r.customerId);
    const deposits = add('0', ...held.map((h) => h.left));
    const vehicle = await this.lockVehicle(tx, scope, r.vehicleId);
    const backTo = input.returnBranchId ?? r.returnBranchId ?? vehicle.branchId;
    if (backTo !== vehicle.branchId) {
      await this.expectReturnBranch(tx, backTo);
      // A booking made at the old branch could no longer be handed over there.
      const waiting =
        (await tx.flRental.count({ where: { vehicleId: vehicle.id, status: 'booked' } })) +
        (await tx.flTrip.count({ where: { vehicleId: vehicle.id, status: 'planned' } }));
      if (waiting) throw new ConflictException({ code: 'CAR_HAS_BOOKINGS' });
    }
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
    const UNIT = { month: 'شهر', week: 'أسبوع', day: 'يوم' } as const;
    const doc = await this.invoices.createDraft(tx, ctx, desk, {
      customerId: r.customerId,
      warehouseId: warehouse.id,
      date: today,
      memo: `تأجير ${r.number}، ${vehicle.plate}`,
      lines: [
        ...bill.parts.map((p) =>
          line(
            `إيجار ${vehicle.plate} ${vehicle.name}${p.unit === 'day' ? '' : ` (${UNIT[p.unit]})`}`,
            String(p.qty),
            p.price,
          ),
        ),
        ...(isZero(bill.lateAmount) ? [] : [line('ساعات تأخير', '1', bill.lateAmount)]),
        ...(isZero(bill.dropoffFee) ? [] : [line('رسوم تسليم في فرع آخر', '1', bill.dropoffFee)]),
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
      data: {
        status: 'returned',
        returnedOn: returned,
        returnTime: input.returnTime ?? null,
        returnBranchId: backTo === r.branchId ? null : backTo,
        rentLines: bill.parts.length,
        fuelIn: input.fuelIn ?? null,
        conditionIn: input.conditionIn ?? null,
        kmIn: input.kmIn,
        invoiceId: doc.id,
      },
      select: { id: true },
    });
    const moved = backTo !== vehicle.branchId;
    if (moved || input.kmIn > vehicle.odometer) {
      await tx.flVehicle.update({
        where: { id: vehicle.id },
        data: {
          ...(input.kmIn > vehicle.odometer ? { odometer: input.kmIn } : {}),
          ...(moved ? { branchId: backTo } : {}),
        },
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
      memo: `ضمان أو دفعة، تأجير ${r.number}`,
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
    const invoiceId = input.invoiceId ?? r.invoiceId;
    if (
      invoiceId !== r.invoiceId &&
      !(await tx.flRentalFine.count({ where: { rentalId: id, invoiceId } }))
    ) {
      throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    }
    const sent = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: {
        id: true,
        number: true,
        allocations: { select: { invoiceId: true, amount: true } },
      },
    });
    if (sent) {
      const part = sent.allocations.find((a) => a.invoiceId === invoiceId);
      if (!part || compare(part.amount.toFixed(), input.amount) !== 0) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { receiptId: sent.id, number: sent.number };
    }
    const owed = await this.owed(tx, invoiceId);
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
      allocations: [{ invoiceId, amount: input.amount }],
    });
    await audit(tx, ctx, 'rental.collect', 'fl_rental', id, { amount: input.amount });
    return { receiptId: receipt.id, number: receipt.number };
  }

  /**
   * A traffic fine that arrives after the car is back: its own invoice to the renter, the money
   * still held set against it first if asked, the rest left on the account.
   */
  async fine(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: FineInput) {
    const r = await this.lock(tx, scope, id);
    const sent = await tx.flRentalFine.findFirst({ where: { requestId: input.requestId } });
    if (sent) {
      if (sent.rentalId !== id || compare(sent.amount.toFixed(), input.amount) !== 0) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { invoiceId: sent.invoiceId };
    }
    if (r.status !== 'returned' || !r.returnedOn) {
      throw new ConflictException({ code: 'NOT_BACK' });
    }
    const fineDate = toDate(input.fineDate);
    // Only while the car was with them.
    if (fineDate < (r.handedOn ?? r.startDate) || fineDate > r.returnedOn) {
      throw new BadRequestException({ code: 'FINE_DATE_OUTSIDE' });
    }
    await requireExact(tx, input.amount);
    const taxCodeId = input.taxCodeId ?? r.taxCodeId;
    await this.expectParty(tx, r.customerId, taxCodeId);
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${r.customerId}::uuid FOR UPDATE`;
    const vehicle = await tx.flVehicle.findUniqueOrThrow({ where: { id: r.vehicleId } });
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: r.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
    const desk = deskScope(r.branchId);
    const doc = await this.invoices.createDraft(tx, ctx, desk, {
      customerId: r.customerId,
      warehouseId: warehouse.id,
      date: await this.today(tx, ctx),
      memo: `مخالفة على تأجير ${r.number}، ${vehicle.plate}`,
      lines: [
        {
          itemId: await this.rentalItem(tx, ctx),
          description: `${input.description} (${input.fineDate})`,
          qty: '1',
          unitPrice: input.amount,
          priceIncludesTax: true as const,
          taxCodeId,
        },
      ],
    });
    const { total } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: doc.id },
      select: { total: true },
    });
    const held = input.useDeposit
      ? (await this.held(tx, id)).filter((h) => h.customerId === r.customerId)
      : [];
    const deposits = add('0', ...held.map((h) => h.left));
    let remaining = compare(deposits, total.toFixed()) > 0 ? total.toFixed() : deposits;
    // Deposits are already in the balance, so they count as paid only when they cover the fine.
    const covered = compare(deposits, total.toFixed()) >= 0 ? total.toFixed() : '0';
    const posted = await this.invoices.postOrSubmit(tx, ctx, desk, doc.id, covered);
    if (posted.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NEEDS_APPROVAL' });
    for (const h of held) {
      const part = compare(h.left, remaining) > 0 ? remaining : h.left;
      if (compare(part, '0') <= 0) continue;
      await this.receipts.allocate(tx, ctx, desk, h.receiptId, [
        { invoiceId: doc.id, amount: part },
      ]);
      remaining = sub(remaining, part);
    }
    await tx.flRentalFine.create({
      data: {
        tenantId: ctx.tenantId,
        rentalId: id,
        requestId: input.requestId,
        description: input.description,
        amount: input.amount,
        fineDate,
        invoiceId: doc.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'rental.fine', 'fl_rental', id, {
      invoiceId: doc.id,
      amount: input.amount,
    });
    return { invoiceId: doc.id };
  }

  async terms(tx: TenantTx): Promise<{ rentalTerms: string | null }> {
    const s = await tx.flSettings.findFirst({ select: { rentalTerms: true } });
    return { rentalTerms: s?.rentalTerms ?? null };
  }

  async saveTerms(tx: TenantTx, ctx: Ctx, rentalTerms: string | null): Promise<void> {
    await tx.flSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, rentalTerms },
      update: { rentalTerms },
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'rental.terms', 'fl_settings', ctx.tenantId);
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
    const fineRows = await tx.flRentalFine.findMany({
      where: { rentalId: id },
      orderBy: { createdAt: 'asc' },
    });
    const fines = [];
    for (const f of fineRows) {
      const doc = await tx.salesInvoice.findUniqueOrThrow({
        where: { id: f.invoiceId },
        select: { number: true },
      });
      fines.push({
        id: f.id,
        description: f.description,
        amount: f.amount.toFixed(),
        date: iso(f.fineDate),
        invoiceId: f.invoiceId,
        invoiceNumber: doc.number,
        owed: await this.owed(tx, f.invoiceId),
      });
    }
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
      weeklyRate: r.weeklyRate?.toFixed() ?? null,
      monthlyRate: r.monthlyRate?.toFixed() ?? null,
      lateHourRate: r.lateHourRate?.toFixed() ?? null,
      pickupTime: r.pickupTime,
      returnTime: r.returnTime,
      fuelOut: r.fuelOut,
      fuelIn: r.fuelIn,
      conditionOut: r.conditionOut,
      conditionIn: r.conditionIn,
      extraDriverName: r.extraDriverName,
      extraDriverLicense:
        r.extraDriverLicense && !fullIds
          ? `••••${r.extraDriverLicense.slice(-4)}`
          : r.extraDriverLicense,
      extraDriverLicenseExpiry: isoOrNull(r.extraDriverLicenseExpiry),
      returnBranchId: r.returnBranchId,
      dropoffFee: r.dropoffFee.toFixed(),
      fines,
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
