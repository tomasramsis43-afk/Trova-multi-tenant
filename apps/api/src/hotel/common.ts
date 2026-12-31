import { ConflictException, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, div, mul, roundToCurrency } from '@trova/money';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';
import { roomTotal } from './pricing.js';

export type { Ctx };

const DAY = 24 * 60 * 60 * 1000;
export const iso = (d: Date): string => d.toISOString().slice(0, 10);
export const plusDays = (d: Date, n: number): Date => new Date(d.getTime() + n * DAY);
export const nightsBetween = (from: Date, to: Date): number =>
  Math.round((to.getTime() - from.getTime()) / DAY);

export function audit(
  tx: TenantTx,
  ctx: Ctx,
  action: string,
  entity: string,
  entityId: string,
  after: object = {},
): Promise<void> {
  return writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: `hotel.${action}`,
    entity,
    entityId,
    after,
  });
}

/** A room or a reservation of a branch outside the scope answers like one that does not exist. */
export function requireBranch(scope: BranchScope, branchId: string, code: string): void {
  if (!inBranchScope(scope, branchId)) throw new NotFoundException({ code });
}

/** The desk works inside the reservation's branch: its warehouse and its cash accounts. */
export const deskScope = (branchId: string): BranchScope => ({
  kind: 'branches',
  ids: new Set([branchId]),
});

export async function lockRoom(tx: TenantTx, scope: BranchScope, id: string) {
  await tx.$executeRaw`SELECT 1 FROM htl_rooms WHERE id = ${id}::uuid FOR UPDATE`;
  const room = await tx.htlRoom.findUnique({ where: { id } });
  if (!room) throw new NotFoundException({ code: 'ROOM_NOT_FOUND' });
  requireBranch(scope, room.branchId, 'ROOM_NOT_FOUND');
  return room;
}

/** Every change of a stay starts here, so two desks never work from the same picture. */
export async function lockReservation(tx: TenantTx, scope: BranchScope, id: string) {
  await tx.$executeRaw`SELECT 1 FROM htl_reservations WHERE id = ${id}::uuid FOR UPDATE`;
  const r = await tx.htlReservation.findUnique({ where: { id } });
  if (!r) throw new NotFoundException({ code: 'RESERVATION_NOT_FOUND' });
  requireBranch(scope, r.branchId, 'RESERVATION_NOT_FOUND');
  return r;
}

/**
 * The reservation that holds a room over [arrival, departure), if any. A guest who stayed past
 * their day still holds the room today.
 */
export async function roomTaken(
  tx: TenantTx,
  roomId: string,
  arrival: Date,
  departure: Date,
  today: Date,
  except?: string,
) {
  const others = await tx.htlReservation.findMany({
    where: {
      roomId,
      status: { in: ['booked', 'checked_in'] },
      arrival: { lt: departure },
      ...(except ? { id: { not: except } } : {}),
    },
    select: { id: true, status: true, departure: true },
  });
  return (
    others.find((o) => {
      const end =
        o.status === 'checked_in' && o.departure < today ? plusDays(today, 1) : o.departure;
      return end > arrival;
    }) ?? null
  );
}

export async function expectFree(
  tx: TenantTx,
  roomId: string,
  arrival: Date,
  departure: Date,
  today: Date,
  except?: string,
): Promise<void> {
  if (await roomTaken(tx, roomId, arrival, departure, today, except)) {
    throw new ConflictException({ code: 'ROOM_TAKEN' });
  }
}

export interface Bill {
  nights: number;
  room: string;
  services: string;
  fee: string;
  total: string;
}

/**
 * What a stay costs. Prices include tax; the fee is added on the room price alone, so that its
 * own tax is in it.
 */
export function billOf(input: {
  /** The price of each night; its length is the number of nights. */
  rates: string[];
  /** A rented stay: the rent still to invoice, in place of the nights' prices. */
  rent?: string;
  charges: { qty: string; unitPrice: string }[];
  feePercent: string;
  currency: string;
}): Bill {
  const { currency } = input;
  const room = input.rent ?? add('0', ...roomTotal(input.rates, currency));
  const services = input.charges.reduce(
    (sum, c) => add(sum, roundToCurrency(mul(c.unitPrice, c.qty), currency)),
    '0',
  );
  const fee = roundToCurrency(div(mul(room, input.feePercent), '100', 6), currency);
  return { nights: input.rates.length, room, services, fee, total: add(room, services, fee) };
}

/**
 * A deposit taken for a group belongs to the group: before one of its rooms goes its own way, what
 * it holds moves to another room still open. With no other open room it stays where it is.
 */
export async function passDeposit(
  tx: TenantTx,
  r: { id: string; groupId: string | null },
): Promise<void> {
  if (!r.groupId) return;
  const heir = await tx.htlReservation.findFirst({
    where: { groupId: r.groupId, id: { not: r.id }, status: { in: ['booked', 'checked_in'] } },
    orderBy: { number: 'asc' },
    select: { id: true },
  });
  if (!heir) return;
  await tx.htlPayment.updateMany({
    where: { reservationId: r.id },
    data: { reservationId: heir.id },
  });
}
