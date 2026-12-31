import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { compare, mul, roundToCurrency, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { nextSalesNumber } from '../sales/posting.js';
import {
  audit,
  expectFree,
  iso,
  lockReservation,
  lockRoom,
  nightsBetween,
  passDeposit,
  type Ctx,
} from './common.js';
import { StayMoneyService } from './money.service.js';
import { listRates, priceList, rentNights, type NightRates } from './pricing.js';

export interface GuestInput {
  name: string;
  idType: 'national' | 'residence' | 'passport' | 'gcc';
  idNumber: string;
  nationality: string;
}
export interface ReservationInput {
  roomId: string;
  customerId: string;
  arrival: string;
  departure: string;
  /** Absent: priced from the list, night by night. */
  nightlyRate?: string;
  monthlyRate?: string;
  taxCodeId: string;
  adults?: number;
  children?: number;
  source?: string | null;
  notes?: string | null;
}
export type ReservationPatch = Partial<
  Pick<
    ReservationInput,
    | 'roomId'
    | 'arrival'
    | 'departure'
    | 'nightlyRate'
    | 'monthlyRate'
    | 'adults'
    | 'children'
    | 'notes'
    | 'taxCodeId'
  >
>;

const MAX_NIGHTS = 365;

function period(arrival: Date, departure: Date): void {
  const nights = nightsBetween(arrival, departure);
  if (nights < 1 || nights > MAX_NIGHTS) throw new BadRequestException({ code: 'DATES_INVALID' });
}

@Injectable()
export class ReservationsService {
  constructor(private readonly money: StayMoneyService) {}

  private async today(tx: TenantTx, ctx: Ctx): Promise<Date> {
    return toDate(await companyDay(tx, ctx.tenantId));
  }

  async list(
    tx: TenantTx,
    scope: BranchScope,
    status: 'booked' | 'checked_in' | 'checked_out' | 'cancelled' | 'no_show' | undefined,
  ) {
    const rows = await tx.htlReservation.findMany({
      where: { ...(status ? { status } : {}), ...branchWhere(scope) },
      orderBy:
        status === 'booked' || status === 'checked_in'
          ? [{ arrival: 'asc' }, { number: 'asc' }]
          : [{ arrival: 'desc' }, { number: 'desc' }],
      take: 300,
    });
    const rooms = new Map(
      (
        await tx.htlRoom.findMany({
          where: { id: { in: rows.map((r) => r.roomId) } },
          select: { id: true, number: true },
        })
      ).map((r) => [r.id, r.number]),
    );
    const guests = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: rows.map((r) => r.customerId) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      room: rooms.get(r.roomId) ?? '',
      guest: guests.get(r.customerId) ?? '',
      arrival: iso(r.arrival),
      departure: iso(r.departure),
      nightlyRate: r.nightlyRate.toFixed(),
      monthlyRate: r.monthlyRate?.toFixed() ?? null,
    }));
  }

  async get(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, idScope: BranchScope) {
    const r = await tx.htlReservation.findUnique({ where: { id } });
    if (!r || (scope.kind !== 'company' && !scope.ids.has(r.branchId))) {
      throw new NotFoundException({ code: 'RESERVATION_NOT_FOUND' });
    }
    const fullIds = inBranchScope(idScope, r.branchId);
    const room = await tx.htlRoom.findUniqueOrThrow({ where: { id: r.roomId } });
    const customer = await tx.customer.findUniqueOrThrow({
      where: { id: r.customerId },
      select: { nameAr: true, phone: true },
    });
    const guests = await tx.htlGuest.findMany({
      where: { reservationId: id },
      orderBy: { createdAt: 'asc' },
    });
    const charges = await tx.htlCharge.findMany({
      where: { reservationId: id, voided: false },
      orderBy: { createdAt: 'asc' },
    });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    return {
      id: r.id,
      number: r.number,
      status: r.status,
      branchId: r.branchId,
      roomId: r.roomId,
      room: room.number,
      customerId: r.customerId,
      groupId: r.groupId,
      guest: customer.nameAr,
      phone: customer.phone,
      arrival: iso(r.arrival),
      departure: iso(r.departure),
      today: iso(await this.today(tx, ctx)),
      nightlyRate: r.nightlyRate.toFixed(),
      monthlyRate: r.monthlyRate?.toFixed() ?? null,
      billedUntil: r.billedUntil ? iso(r.billedUntil) : null,
      nightRates: r.nightRates
        ? Object.entries(r.nightRates as NightRates)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([day, rate]) => ({ day, rate }))
        : null,
      adults: r.adults,
      children: r.children,
      source: r.source,
      notes: r.notes,
      guests: guests.map((g) => ({
        name: g.name,
        idType: g.idType,
        // Whoever only reads sees the end of the number.
        idNumber: fullIds ? g.idNumber : `••••${g.idNumber.slice(-4)}`,
        nationality: g.nationality,
      })),
      charges: charges.map((c) => ({
        id: c.id,
        goods: Boolean(c.itemId),
        description: c.description,
        qty: c.qty.toFixed(),
        unitPrice: c.unitPrice.toFixed(),
        amount: roundToCurrency(mul(c.unitPrice.toFixed(), c.qty.toFixed()), baseCurrency),
      })),
      ...(await this.money.folio(tx, ctx, r)),
    };
  }

  async statement(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string) {
    const r = await tx.htlReservation.findUnique({ where: { id } });
    if (!r || !inBranchScope(scope, r.branchId)) {
      throw new NotFoundException({ code: 'RESERVATION_NOT_FOUND' });
    }
    const customer = await tx.customer.findUniqueOrThrow({
      where: { id: r.customerId },
      select: { nameAr: true, phone: true },
    });
    return {
      number: r.number,
      status: r.status,
      guest: customer.nameAr,
      phone: customer.phone,
      arrival: iso(r.arrival),
      adults: r.adults,
      children: r.children,
      today: iso(await this.today(tx, ctx)),
      ...(await this.money.statement(tx, ctx, r)),
    };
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

  async create(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    input: ReservationInput,
    groupId?: string,
  ) {
    // Two desks booking one room queue on the room, so both cannot pass the check.
    const room = await lockRoom(tx, scope, input.roomId);
    if (!room.isActive || room.state === 'out_of_order') {
      throw new ConflictException({ code: 'ROOM_NOT_AVAILABLE' });
    }
    await this.expectParty(tx, input.customerId, input.taxCodeId);
    // Found out now rather than at check-out, when the desk cannot fix it.
    if (!(await tx.warehouse.count({ where: { branchId: room.branchId, isActive: true } }))) {
      throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
    }
    const arrival = toDate(input.arrival);
    const departure = toDate(input.departure);
    period(arrival, departure);
    const today = await this.today(tx, ctx);
    if (arrival < today) throw new BadRequestException({ code: 'ARRIVAL_PAST' });
    await expectFree(tx, room.id, arrival, departure, today);
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: room.branchId },
      select: { code: true },
    });
    if (input.monthlyRate && input.nightlyRate) {
      throw new BadRequestException({ code: 'DATES_INVALID' });
    }
    const nightRates = input.monthlyRate
      ? rentNights(input.monthlyRate, arrival, departure)
      : input.nightlyRate
        ? null
        : listRates(await priceList(tx), room.typeId, arrival, nightsBetween(arrival, departure));
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      room.branchId,
      branch.code,
      'RSV',
      arrival.getUTCFullYear(),
    );
    const r = await tx.htlReservation.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: room.branchId,
        roomId: room.id,
        customerId: input.customerId,
        number,
        arrival,
        departure,
        nightlyRate: input.nightlyRate ?? Object.values(nightRates!)[0]!,
        ...(nightRates ? { nightRates } : {}),
        ...(input.monthlyRate ? { monthlyRate: input.monthlyRate } : {}),
        taxCodeId: input.taxCodeId,
        adults: input.adults ?? 1,
        children: input.children ?? 0,
        source: input.source ?? null,
        notes: input.notes ?? null,
        createdBy: ctx.userId,
        ...(groupId ? { groupId } : {}),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'reservation.create', 'htl_reservation', r.id, { number });
    return { id: r.id, number };
  }

  /** Dates, room, price and counts. A guest who is in may move room or stay longer. */
  async update(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, input: ReservationPatch) {
    const r = await lockReservation(tx, scope, id);
    if (r.status !== 'booked' && r.status !== 'checked_in') {
      throw new ConflictException({ code: 'RESERVATION_CLOSED' });
    }
    const inside = r.status === 'checked_in';
    const arrival = input.arrival ? toDate(input.arrival) : r.arrival;
    if (inside && arrival.getTime() !== r.arrival.getTime()) {
      throw new ConflictException({ code: 'ALREADY_CHECKED_IN' });
    }
    const departure = input.departure ? toDate(input.departure) : r.departure;
    period(arrival, departure);
    const today = await this.today(tx, ctx);
    if (arrival.getTime() !== r.arrival.getTime() && arrival < today) {
      throw new BadRequestException({ code: 'ARRIVAL_PAST' });
    }
    if (inside && departure < today) throw new BadRequestException({ code: 'DATES_INVALID' });
    const roomId = input.roomId ?? r.roomId;
    // The old room first, then the new: a swap between two desks waits instead of crossing.
    const moving = roomId !== r.roomId;
    if (input.taxCodeId) await this.expectParty(tx, r.customerId, input.taxCodeId);
    const room = await lockRoom(tx, scope, roomId);
    if (room.branchId !== r.branchId) throw new BadRequestException({ code: 'ROOM_OTHER_BRANCH' });
    if (moving) {
      if (!room.isActive || room.state === 'out_of_order') {
        throw new ConflictException({ code: 'ROOM_NOT_AVAILABLE' });
      }
      if (inside && room.state !== 'clean') throw new ConflictException({ code: 'ROOM_NOT_READY' });
      // Someone due out today is still in until they check out.
      if (inside && (await tx.htlReservation.count({ where: { roomId, status: 'checked_in' } }))) {
        throw new ConflictException({ code: 'ROOM_OCCUPIED' });
      }
    }
    await expectFree(tx, roomId, arrival, departure, today, id);
    // A booking priced from the list keeps the nights agreed and prices the new ones.
    const dated =
      arrival.getTime() !== r.arrival.getTime() || departure.getTime() !== r.departure.getTime();
    // A rented stay stays rented; a typed night price does not apply to it, nor a month's to nights.
    if (r.monthlyRate ? input.nightlyRate : input.monthlyRate) {
      throw new ConflictException({ code: 'PRICING_FIXED' });
    }
    const monthly = input.monthlyRate ?? r.monthlyRate?.toFixed();
    if (r.billedUntil) {
      // Months already invoiced are settled: their price, start and end do not move.
      if (departure < r.billedUntil || input.monthlyRate || input.taxCodeId) {
        throw new ConflictException({ code: 'RENT_BILLED' });
      }
    }
    const rented =
      monthly && (dated || input.monthlyRate) ? rentNights(monthly, arrival, departure) : undefined;
    const nightRates =
      !monthly && !input.nightlyRate && r.nightRates && dated
        ? listRates(
            await priceList(tx),
            room.typeId,
            arrival,
            nightsBetween(arrival, departure),
            r.nightRates as NightRates,
          )
        : undefined;
    await tx.htlReservation.update({
      where: { id },
      data: {
        roomId,
        arrival,
        departure,
        ...(input.nightlyRate ? { nightlyRate: input.nightlyRate, nightRates: Prisma.DbNull } : {}),
        ...(nightRates ? { nightRates, nightlyRate: Object.values(nightRates)[0]! } : {}),
        ...(rented ? { nightRates: rented, nightlyRate: Object.values(rented)[0]! } : {}),
        ...(input.monthlyRate ? { monthlyRate: input.monthlyRate } : {}),
        ...(input.adults === undefined ? {} : { adults: input.adults }),
        ...(input.children === undefined ? {} : { children: input.children }),
        ...(input.notes === undefined ? {} : { notes: input.notes }),
        ...(input.taxCodeId ? { taxCodeId: input.taxCodeId } : {}),
      },
      select: { id: true },
    });
    if (moving && inside) {
      await tx.htlRoom.update({
        where: { id: r.roomId },
        data: { state: 'dirty' },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'reservation.update', 'htl_reservation', id, input);
  }

  /** The guest arrives: the room must be free and clean, and every guest has their papers. */
  async checkIn(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, guests: GuestInput[]) {
    const r = await lockReservation(tx, scope, id);
    if (r.status !== 'booked') throw new ConflictException({ code: 'RESERVATION_CLOSED' });
    const today = await this.today(tx, ctx);
    if (r.arrival > today) throw new ConflictException({ code: 'CHECK_IN_EARLY' });
    if (r.departure <= today) throw new ConflictException({ code: 'CHECK_IN_LATE' });
    const room = await lockRoom(tx, scope, r.roomId);
    if (await tx.htlReservation.count({ where: { roomId: room.id, status: 'checked_in' } })) {
      throw new ConflictException({ code: 'ROOM_OCCUPIED' });
    }
    if (!room.isActive || room.state === 'out_of_order') {
      throw new ConflictException({ code: 'ROOM_NOT_AVAILABLE' });
    }
    if (room.state !== 'clean') throw new ConflictException({ code: 'ROOM_NOT_READY' });
    await tx.htlGuest.deleteMany({ where: { reservationId: id } });
    await tx.htlGuest.createMany({
      data: guests.map((g) => ({ ...g, tenantId: ctx.tenantId, reservationId: id })),
    });
    await tx.htlReservation.update({
      where: { id },
      data: { status: 'checked_in', checkedInAt: new Date() },
      select: { id: true },
    });
    // Identity numbers stay out of the audit log.
    await audit(tx, ctx, 'check_in', 'htl_reservation', id, { guests: guests.length });
  }

  async addCharge(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: { description: string; qty: string; unitPrice: string; itemId?: string },
  ) {
    const r = await lockReservation(tx, scope, id);
    if (r.status !== 'booked' && r.status !== 'checked_in') {
      throw new ConflictException({ code: 'RESERVATION_CLOSED' });
    }
    if (input.itemId) await this.expectStock(tx, r.branchId, input.itemId, input.qty);
    const row = await tx.htlCharge.create({
      data: { ...input, tenantId: ctx.tenantId, reservationId: id, createdBy: ctx.userId },
      select: { id: true },
    });
    await audit(tx, ctx, 'charge.add', 'htl_reservation', id, {
      chargeId: row.id,
      amount: mul(input.unitPrice, input.qty),
    });
    return row;
  }

  /** The goods a desk may add to a bill, with what the branch still has of each. */
  async items(tx: TenantTx, scope: BranchScope, id: string) {
    const r = await tx.htlReservation.findUnique({ where: { id }, select: { branchId: true } });
    if (!r || !inBranchScope(scope, r.branchId)) {
      throw new NotFoundException({ code: 'RESERVATION_NOT_FOUND' });
    }
    const items = await tx.item.findMany({
      where: { isStocked: true, isActive: true, tracking: 'none' },
      select: { id: true, nameAr: true, salePriceGross: true },
      orderBy: { nameAr: 'asc' },
      take: 500,
    });
    const free = await this.freeStock(
      tx,
      r.branchId,
      items.map((i) => i.id),
    );
    return items.map((i) => ({
      id: i.id,
      nameAr: i.nameAr,
      price: i.salePriceGross?.toFixed() ?? null,
      available: free.get(i.id) ?? '0',
    }));
  }

  /** What the branch's store holds less what open stays already took and have not been billed. */
  private async freeStock(tx: TenantTx, branchId: string, itemIds: string[]) {
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
    const balances = await tx.stockBalance.findMany({
      where: { warehouseId: warehouse.id, itemId: { in: itemIds } },
      select: { itemId: true, qty: true },
    });
    const taken = await tx.$queryRaw<{ itemId: string; qty: string }[]>`
      SELECT c.item_id AS "itemId", sum(c.qty)::text AS qty
        FROM htl_charges c
        JOIN htl_reservations r ON r.tenant_id = c.tenant_id AND r.id = c.reservation_id
       WHERE r.branch_id = ${branchId}::uuid AND r.status IN ('booked', 'checked_in')
         AND NOT c.voided AND c.item_id IS NOT NULL
       GROUP BY c.item_id`;
    const used = new Map(taken.map((t) => [t.itemId, t.qty]));
    return new Map(
      balances.map((b) => [b.itemId, sub(b.qty.toFixed(), used.get(b.itemId) ?? '0')]),
    );
  }

  /** Goods must be there to hand over, unless the company sells below zero. */
  private async expectStock(tx: TenantTx, branchId: string, itemId: string, qty: string) {
    const item = await tx.item.findUnique({
      where: { id: itemId },
      select: { isStocked: true, isActive: true, tracking: true },
    });
    if (!item?.isActive || !item.isStocked || item.tracking !== 'none') {
      throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    }
    const { negativeStockPolicy } = await tx.tenant.findFirstOrThrow({
      select: { negativeStockPolicy: true },
    });
    if (negativeStockPolicy !== 'block') return;
    // Two desks taking the last bottle queue on the item.
    await tx.$executeRaw`SELECT 1 FROM items WHERE id = ${itemId}::uuid FOR UPDATE`;
    const free = await this.freeStock(tx, branchId, [itemId]);
    if (compare(free.get(itemId) ?? '0', qty) < 0) {
      throw new ConflictException({ code: 'INSUFFICIENT_STOCK' });
    }
  }

  async voidCharge(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string, chargeId: string) {
    const r = await lockReservation(tx, scope, id);
    if (r.status !== 'booked' && r.status !== 'checked_in') {
      throw new ConflictException({ code: 'RESERVATION_CLOSED' });
    }
    const n = await tx.htlCharge.updateMany({
      where: { id: chargeId, reservationId: id, voided: false },
      data: { voided: true },
    });
    if (!n.count) throw new NotFoundException({ code: 'CHARGE_NOT_FOUND' });
    await audit(tx, ctx, 'charge.void', 'htl_reservation', id, { chargeId });
  }

  /** A booking that will not happen. Money held for it is given back first. */
  async close(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    status: 'cancelled' | 'no_show',
    settle?: { fee: string; accountId?: string; collect: BranchScope },
  ) {
    const r = await lockReservation(tx, scope, id);
    // Moving the deposit takes the collect permission on this branch.
    if (settle && !inBranchScope(settle.collect, r.branchId)) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: 'hotel.collect' });
    }
    if (r.status !== 'booked') throw new ConflictException({ code: 'RESERVATION_CLOSED' });
    if (status === 'no_show' && r.arrival > (await this.today(tx, ctx))) {
      throw new ConflictException({ code: 'CHECK_IN_EARLY' });
    }
    let invoiceId: string | null = null;
    // Unless a fee is to be kept out of it, a group's deposit stays with the group.
    if (!settle || Number(settle.fee) === 0) await passDeposit(tx, r);
    if (await this.money.holdsMoney(tx, id)) {
      // Money is never left behind without the desk saying what happens to it.
      if (!settle) throw new ConflictException({ code: 'DEPOSIT_HELD' });
      invoiceId = await this.money.settleClosed(tx, ctx, r, settle);
    } else if (settle && Number(settle.fee) > 0) {
      throw new ConflictException({ code: 'FEE_ABOVE_DEPOSIT' });
    }
    await tx.htlReservation.update({
      where: { id },
      data: { status, invoiceId },
      select: { id: true },
    });
    await audit(tx, ctx, `reservation.${status}`, 'htl_reservation', id, {
      invoiceId,
      fee: settle?.fee ?? '0',
    });
  }
}
