import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { add } from '@trova/money';
import { OWNER_ROLE } from '../authz/permissions.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { people } from '../maintenance/common.js';
import { expectBranch, isDuplicate } from '../restaurant/common.js';
import { receivingAccounts } from '../sales/receipt.service.js';
import { audit, deskScope, iso, lockRoom, nightsBetween, roomTaken, type Ctx } from './common.js';
import { listRates, priceList, roomTotal } from './pricing.js';

export interface TypeInput {
  name?: string;
  nightlyPrice?: string;
  weekendPrice?: string | null;
  monthlyPrice?: string | null;
  maxGuests?: number;
  isActive?: boolean;
}
export interface RoomInput {
  branchId?: string;
  typeId?: string;
  number?: string;
  floor?: string | null;
  isActive?: boolean;
}

@Injectable()
export class RoomsService {
  /** What the forms need. */
  async options(tx: TenantTx, scope: BranchScope) {
    const branches = await tx.branch.findMany({
      where: {
        isActive: true,
        ...(scope.kind === 'company' ? {} : { id: { in: [...scope.ids] } }),
      },
      select: { id: true, nameAr: true },
      orderBy: { code: 'asc' },
    });
    const { baseCurrency, vatNumber } = await tx.tenant.findFirstOrThrow({
      select: { baseCurrency: true, vatNumber: true },
    });
    const out = [];
    for (const b of branches) {
      const accounts = (await receivingAccounts(tx, deskScope(b.id)))
        .filter((a) => a.isActive && (!a.currency || a.currency === baseCurrency))
        .map((a) => ({ id: a.id, code: a.code, nameAr: a.nameAr }));
      out.push({ ...b, accounts });
    }
    const taxCodes = await tx.taxCode.findMany({
      where: { isActive: true },
      select: { id: true, nameAr: true, rate: true, category: true },
      orderBy: { code: 'asc' },
    });
    // The same rule as the other apps: with a VAT number the standard rate, without one none.
    const zero = taxCodes.filter((t) => t.rate.isZero());
    const usual = vatNumber
      ? taxCodes.find((t) => t.category === 'S' && !t.rate.isZero())
      : (zero.find((t) => t.category === 'O') ?? zero[0]);
    return {
      saleTaxId: usual?.id ?? null,
      currency: baseCurrency,
      branches: out,
      taxCodes: taxCodes.map((t) => ({ id: t.id, nameAr: t.nameAr, rate: t.rate.toFixed() })),
    };
  }

  async settings(tx: TenantTx) {
    const s = await tx.htlSettings.findFirst();
    return {
      feePercent: s?.feePercent.toFixed() ?? '0',
      feeName: s?.feeName ?? null,
      weekendDays: s?.weekendDays ?? [4, 5],
    };
  }

  async saveSettings(
    tx: TenantTx,
    ctx: Ctx,
    input: { feePercent: string; feeName?: string | null; weekendDays?: number[] },
  ) {
    const data = {
      feePercent: input.feePercent,
      feeName: input.feeName ?? null,
      ...(input.weekendDays ? { weekendDays: [...new Set(input.weekendDays)].sort() } : {}),
    };
    await tx.htlSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, ...data },
      update: data,
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'settings.update', 'tenant', ctx.tenantId, data);
  }

  async types(tx: TenantTx) {
    const rows = await tx.htlRoomType.findMany({ orderBy: { name: 'asc' } });
    return rows.map((t) => ({
      id: t.id,
      name: t.name,
      nightlyPrice: t.nightlyPrice.toFixed(),
      weekendPrice: t.weekendPrice?.toFixed() ?? null,
      monthlyPrice: t.monthlyPrice?.toFixed() ?? null,
      maxGuests: t.maxGuests,
      isActive: t.isActive,
    }));
  }

  /** Every season, the next ones first; past seasons stay for the record. */
  async seasons(tx: TenantTx) {
    const rows = await tx.htlSeason.findMany({ orderBy: [{ fromDay: 'desc' }, { name: 'asc' }] });
    return rows.map((s) => ({
      id: s.id,
      typeId: s.typeId,
      name: s.name,
      from: iso(s.fromDay),
      to: iso(s.toDay),
      price: s.price.toFixed(),
      weekendPrice: s.weekendPrice?.toFixed() ?? null,
    }));
  }

  async createSeason(
    tx: TenantTx,
    ctx: Ctx,
    input: {
      typeId: string;
      name: string;
      from: string;
      to: string;
      price: string;
      weekendPrice?: string | null;
    },
  ) {
    const fromDay = toDate(input.from);
    const toDay = toDate(input.to);
    const days = nightsBetween(fromDay, toDay) + 1;
    if (days < 1 || days > 366) throw new BadRequestException({ code: 'DATES_INVALID' });
    // Two saves of seasons of one type queue here, so the overlap check holds.
    await tx.$executeRaw`SELECT 1 FROM htl_room_types WHERE id = ${input.typeId}::uuid FOR UPDATE`;
    await this.expectType(tx, input.typeId);
    const clash = await tx.htlSeason.count({
      where: { typeId: input.typeId, fromDay: { lte: toDay }, toDay: { gte: fromDay } },
    });
    if (clash) throw new ConflictException({ code: 'SEASON_OVERLAP' });
    const row = await tx.htlSeason.create({
      data: {
        tenantId: ctx.tenantId,
        typeId: input.typeId,
        name: input.name,
        fromDay,
        toDay,
        price: input.price,
        weekendPrice: input.weekendPrice ?? null,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'season.create', 'htl_season', row.id, input);
    return row;
  }

  /** Bookings already made keep their agreed prices. */
  async removeSeason(tx: TenantTx, ctx: Ctx, id: string) {
    const n = await tx.htlSeason.deleteMany({ where: { id } });
    if (!n.count) throw new NotFoundException({ code: 'SEASON_NOT_FOUND' });
    await audit(tx, ctx, 'season.delete', 'htl_season', id);
  }

  async createType(
    tx: TenantTx,
    ctx: Ctx,
    input: TypeInput & { name: string; nightlyPrice: string },
  ) {
    try {
      const row = await tx.htlRoomType.create({
        data: { ...input, tenantId: ctx.tenantId },
        select: { id: true },
      });
      await audit(tx, ctx, 'room_type.create', 'htl_room_type', row.id);
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ROOM_TYPE_EXISTS' });
      throw err;
    }
  }

  async updateType(tx: TenantTx, ctx: Ctx, id: string, input: TypeInput) {
    if (!(await tx.htlRoomType.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'ROOM_TYPE_NOT_FOUND' });
    }
    try {
      await tx.htlRoomType.update({ where: { id }, data: input, select: { id: true } });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ROOM_TYPE_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'room_type.update', 'htl_room_type', id, input);
  }

  private async expectType(tx: TenantTx, id: string): Promise<void> {
    const t = await tx.htlRoomType.findUnique({ where: { id }, select: { isActive: true } });
    if (!t?.isActive) throw new BadRequestException({ code: 'ROOM_TYPE_NOT_FOUND' });
  }

  async createRoom(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    input: RoomInput & { branchId: string; typeId: string; number: string },
  ) {
    if (scope.kind !== 'company' && !scope.ids.has(input.branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
    await expectBranch(tx, input.branchId);
    await this.expectType(tx, input.typeId);
    try {
      const row = await tx.htlRoom.create({
        data: { ...input, tenantId: ctx.tenantId },
        select: { id: true },
      });
      await audit(tx, ctx, 'room.create', 'htl_room', row.id);
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ROOM_EXISTS' });
      throw err;
    }
  }

  async updateRoom(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: Omit<RoomInput, 'branchId'>,
  ) {
    await lockRoom(tx, scope, id);
    if (input.typeId) await this.expectType(tx, input.typeId);
    if (input.isActive === false) {
      const open = await tx.htlReservation.count({
        where: { roomId: id, status: { in: ['booked', 'checked_in'] } },
      });
      if (open) throw new ConflictException({ code: 'ROOM_HAS_RESERVATIONS' });
    }
    try {
      await tx.htlRoom.update({ where: { id }, data: input, select: { id: true } });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ROOM_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'room.update', 'htl_room', id, input);
  }

  /** Cleaned, needs cleaning, or out of order. */
  async setState(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    state: 'clean' | 'dirty' | 'out_of_order',
  ) {
    await lockRoom(tx, scope, id);
    if (state === 'out_of_order') {
      const inside = await tx.htlReservation.count({ where: { roomId: id, status: 'checked_in' } });
      if (inside) throw new ConflictException({ code: 'ROOM_OCCUPIED' });
    }
    await tx.htlRoom.update({
      where: { id },
      data: { state, ...(state === 'clean' ? { cleanerId: null } : {}) },
      select: { id: true },
    });
    await audit(tx, ctx, 'room.state', 'htl_room', id, { state });
  }

  /** Members who may clean: the owner and whoever holds the housekeeping permission. */
  async cleaners(tx: TenantTx, ctx: Ctx) {
    const members = await tx.membership.findMany({
      where: {
        tenantId: ctx.tenantId,
        status: 'active',
        expiresAt: null,
        roles: {
          some: {
            role: {
              OR: [
                { key: OWNER_ROLE },
                { permissions: { some: { permissionKey: 'hotel.housekeeping' } } },
              ],
            },
          },
        },
      },
      select: { userId: true },
    });
    const person = await people(
      tx,
      members.map((m) => m.userId),
    );
    return members
      .map((m) => ({ id: m.userId, name: person(m.userId)!.email }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Who is to clean these rooms; `userId` null takes the request back. */
  async assign(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    roomIds: string[],
    userId: string | null,
  ) {
    if (userId && !(await this.cleaners(tx, ctx)).some((c) => c.id === userId)) {
      throw new BadRequestException({ code: 'CLEANER_NOT_FOUND' });
    }
    for (const id of [...roomIds].sort()) {
      const room = await lockRoom(tx, scope, id);
      if (room.state !== 'dirty') throw new ConflictException({ code: 'ROOM_NOT_DIRTY' });
      await tx.htlRoom.update({ where: { id }, data: { cleanerId: userId }, select: { id: true } });
    }
    await audit(tx, ctx, 'room.assign', 'tenant', ctx.tenantId, { rooms: roomIds.length, userId });
  }

  /** Every room as it is today. Without the right to see stays, no guest names or numbers. */
  async board(tx: TenantTx, ctx: Ctx, scope: BranchScope, named: BranchScope) {
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const rooms = await tx.htlRoom.findMany({
      where: { isActive: true, ...branchWhere(scope) },
    });
    const types = new Map((await tx.htlRoomType.findMany()).map((t) => [t.id, t]));
    const stays = await tx.htlReservation.findMany({
      where: {
        roomId: { in: rooms.map((r) => r.id) },
        OR: [{ status: 'checked_in' }, { status: 'booked', arrival: { lte: today } }],
      },
      orderBy: { arrival: 'asc' },
    });
    const guests = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: stays.map((s) => s.customerId) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    const names = new Map((await this.cleaners(tx, ctx)).map((c) => [c.id, c.name]));
    const brief = (s: (typeof stays)[number] | undefined, branchId: string) =>
      s
        ? {
            ...(inBranchScope(named, branchId)
              ? { id: s.id, number: s.number, guest: guests.get(s.customerId) ?? '' }
              : {}),
            arrival: iso(s.arrival),
            departure: iso(s.departure),
          }
        : null;
    return {
      today: iso(today),
      rooms: rooms
        .map((r) => {
          const inside = stays.find((s) => s.roomId === r.id && s.status === 'checked_in');
          // A booking nobody came for must not hide today's arrival.
          const waiting = stays.filter((s) => s.roomId === r.id && s.status === 'booked');
          const coming = waiting.find((s) => s.departure > today) ?? waiting[0];
          return {
            id: r.id,
            branchId: r.branchId,
            number: r.number,
            floor: r.floor,
            typeId: r.typeId,
            type: types.get(r.typeId)?.name ?? '',
            state: r.state,
            cleaner: r.cleanerId ? (names.get(r.cleanerId) ?? null) : null,
            mine: r.cleanerId === ctx.userId,
            occupied: Boolean(inside),
            departing: Boolean(inside && inside.departure <= today),
            stay: brief(inside, r.branchId),
            arriving: brief(coming, r.branchId),
          };
        })
        .sort((a, b) => a.number.localeCompare(b.number, 'ar', { numeric: true })),
    };
  }

  /** The rooms that can be sold over a period. */
  async available(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    arrival: string,
    departure: string,
    except?: string,
  ) {
    const from = toDate(arrival);
    const to = toDate(departure);
    if (to <= from) throw new BadRequestException({ code: 'DATES_INVALID' });
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const rooms = await tx.htlRoom.findMany({
      where: { isActive: true, state: { not: 'out_of_order' }, ...branchWhere(scope) },
    });
    const types = new Map((await tx.htlRoomType.findMany()).map((t) => [t.id, t]));
    const list = await priceList(tx);
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const nights = nightsBetween(from, to);
    if (nights > 365) throw new BadRequestException({ code: 'DATES_INVALID' });
    const free = [];
    for (const r of rooms) {
      if (await roomTaken(tx, r.id, from, to, today, except)) continue;
      const t = types.get(r.typeId)!;
      const rates = Object.values(listRates(list, r.typeId, from, nights));
      free.push({
        id: r.id,
        branchId: r.branchId,
        number: r.number,
        type: t.name,
        nightlyPrice: rates[0]!,
        /** The room alone over the whole period at list prices, without the fee. */
        total: add('0', ...roomTotal(rates, baseCurrency)),
        varies: new Set(rates).size > 1,
        monthlyPrice: t.monthlyPrice?.toFixed() ?? null,
        maxGuests: t.maxGuests,
      });
    }
    return free.sort((a, b) => a.number.localeCompare(b.number, 'ar', { numeric: true }));
  }
}
