import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add } from '@trova/money';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { audit, iso, lockReservation, passDeposit, type Ctx } from './common.js';
import { StayMoneyService, type CheckoutInput } from './money.service.js';
import { ReservationsService } from './reservations.service.js';

export interface GroupInput {
  name: string;
  customerId: string;
  roomIds: string[];
  arrival: string;
  departure: string;
  taxCodeId: string;
  source?: string | null;
  notes?: string | null;
}

@Injectable()
export class GroupsService {
  constructor(
    private readonly reservations: ReservationsService,
    private readonly money: StayMoneyService,
  ) {}

  /** All the rooms or none: one of them taken and nothing is booked. */
  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: GroupInput) {
    const rooms = await tx.htlRoom.findMany({
      where: { id: { in: input.roomIds }, ...branchWhere(scope) },
      select: { id: true, branchId: true },
    });
    if (rooms.length !== input.roomIds.length) {
      throw new NotFoundException({ code: 'ROOM_NOT_FOUND' });
    }
    if (new Set(rooms.map((r) => r.branchId)).size > 1) {
      throw new BadRequestException({ code: 'ROOM_OTHER_BRANCH' });
    }
    const branchId = rooms[0]!.branchId;
    const payer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { isActive: true },
    });
    if (!payer?.isActive) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
    const group = await tx.htlGroup.create({
      data: {
        tenantId: ctx.tenantId,
        branchId,
        customerId: input.customerId,
        name: input.name,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    // In one order, so two desks booking the same rooms queue instead of blocking each other.
    for (const roomId of [...input.roomIds].sort()) {
      await this.reservations.create(
        tx,
        ctx,
        scope,
        {
          roomId,
          customerId: input.customerId,
          arrival: input.arrival,
          departure: input.departure,
          taxCodeId: input.taxCodeId,
          source: input.source,
          notes: input.notes,
        },
        group.id,
      );
    }
    await audit(tx, ctx, 'group.create', 'htl_group', group.id, { rooms: input.roomIds.length });
    return group;
  }

  async list(tx: TenantTx, scope: BranchScope) {
    const groups = await tx.htlGroup.findMany({
      where: branchWhere(scope),
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const stays = await tx.htlReservation.findMany({
      where: { groupId: { in: groups.map((g) => g.id) } },
      select: { groupId: true, status: true, arrival: true, departure: true },
    });
    const names = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: groups.map((g) => g.customerId) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    return groups.map((g) => {
      const own = stays.filter((s) => s.groupId === g.id);
      const live = own.filter((s) => s.status !== 'cancelled' && s.status !== 'no_show');
      return {
        id: g.id,
        name: g.name,
        customer: names.get(g.customerId) ?? '',
        rooms: live.length,
        inside: live.filter((s) => s.status === 'checked_in').length,
        open: live.some((s) => s.status !== 'checked_out'),
        arrival: live.length
          ? iso(new Date(Math.min(...live.map((s) => s.arrival.getTime()))))
          : null,
        departure: live.length
          ? iso(new Date(Math.max(...live.map((s) => s.departure.getTime()))))
          : null,
      };
    });
  }

  private async load(tx: TenantTx, scope: BranchScope, id: string) {
    const group = await tx.htlGroup.findUnique({ where: { id } });
    if (!group || !inBranchScope(scope, group.branchId)) {
      throw new NotFoundException({ code: 'GROUP_NOT_FOUND' });
    }
    const stays = await tx.htlReservation.findMany({
      where: { groupId: id },
      orderBy: { number: 'asc' },
    });
    return { group, stays };
  }

  /** The rooms of the group, what each has run up, and what the group has paid. */
  async get(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string) {
    const { group, stays } = await this.load(tx, scope, id);
    const customer = await tx.customer.findUniqueOrThrow({
      where: { id: group.customerId },
      select: { nameAr: true, phone: true },
    });
    const numbers = new Map(
      (
        await tx.htlRoom.findMany({
          where: { id: { in: stays.map((s) => s.roomId) } },
          select: { id: true, number: true },
        })
      ).map((r) => [r.id, r.number]),
    );
    const rooms = [];
    let total = '0';
    let leaveNowTotal = '0';
    let deposits = '0';
    let early = false;
    let invoiceId: string | null = null;
    for (const r of stays) {
      const folio = await this.money.folio(tx, ctx, r);
      deposits = add(deposits, folio.deposits);
      const open = r.status === 'booked' || r.status === 'checked_in';
      if (open && folio.bill) {
        total = add(total, folio.bill.total);
        leaveNowTotal = add(leaveNowTotal, (folio.leaveNow ?? folio.bill).total);
        early = early || Boolean(folio.leaveNow);
      }
      if (r.status === 'checked_out') invoiceId = r.invoiceId;
      rooms.push({
        id: r.id,
        number: r.number,
        room: numbers.get(r.roomId) ?? '',
        status: r.status,
        arrival: iso(r.arrival),
        departure: iso(r.departure),
        total: folio.bill?.total ?? null,
      });
    }
    return {
      id: group.id,
      name: group.name,
      branchId: group.branchId,
      customer: customer.nameAr,
      phone: customer.phone,
      rooms,
      total,
      leaveNowTotal: early ? leaveNowTotal : null,
      deposits,
      invoiceId,
      waiting: stays.some((s) => s.status === 'booked'),
      inside: stays.filter((s) => s.status === 'checked_in').length,
    };
  }

  async checkout(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: Omit<CheckoutInput, 'departure'> & { leaveNow?: boolean },
  ) {
    const { group, stays } = await this.load(tx, scope, id);
    // In one order, as for booking.
    const locked = [];
    for (const s of [...stays].sort((a, b) => a.id.localeCompare(b.id))) {
      const r = await lockReservation(tx, scope, s.id);
      // A room taken out of the group while we waited is not ours any more.
      if (r.groupId === id) locked.push(r);
    }
    return this.money.checkoutGroup(tx, ctx, locked, input, `مجموعة ${group.name}`);
  }

  /** The room is billed on its own from now on. */
  async leave(tx: TenantTx, ctx: Ctx, scope: BranchScope, reservationId: string) {
    const r = await lockReservation(tx, scope, reservationId);
    if (!r.groupId) throw new ConflictException({ code: 'NOT_IN_GROUP' });
    if (r.status !== 'booked' && r.status !== 'checked_in') {
      throw new ConflictException({ code: 'RESERVATION_CLOSED' });
    }
    await passDeposit(tx, r);
    await tx.htlReservation.update({
      where: { id: reservationId },
      data: { groupId: null },
      select: { id: true },
    });
    await audit(tx, ctx, 'group.leave', 'htl_reservation', reservationId, { groupId: r.groupId });
  }
}
