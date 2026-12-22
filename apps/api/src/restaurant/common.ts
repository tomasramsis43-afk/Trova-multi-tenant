import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { AuthzService } from '../authz/authz.service.js';
import type { AuthzRequest } from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import type { PrismaService } from '../database/prisma.service.js';

export interface Ctx {
  tenantId: string;
  userId: string;
}

export const uuid = z.string().uuid();
export const text = (max: number) => z.string().trim().min(1).max(max);

export const ctxOf = (req: AuthzRequest): Ctx => ({
  tenantId: req.auth!.tenantId!,
  userId: req.auth!.userId,
});

export const inTenant = <T>(
  prisma: PrismaService,
  req: AuthzRequest,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> => prisma.forContext(ctxOf(req), fn);

/** For routes that several roles share: the guard itself only knows one permission per route. */
export function needAny(req: AuthzRequest, ...keys: [string, ...string[]]): void {
  if (keys.some((k) => AuthzService.allows(req.grants!, k))) return;
  throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: keys[0] });
}

export const isDuplicate = (err: unknown): boolean => (err as { code?: string }).code === 'P2002';

export async function expectBranch(tx: TenantTx, id: string): Promise<void> {
  const branch = await tx.branch.findUnique({ where: { id }, select: { isActive: true } });
  if (!branch?.isActive) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
}

/** Every change of an order starts here, so two of them never work from the same picture. */
export async function lockOrder(tx: TenantTx, id: string) {
  await tx.$executeRaw`SELECT 1 FROM restaurant_orders WHERE id = ${id}::uuid FOR UPDATE`;
  const order = await tx.restaurantOrder.findUnique({ where: { id } });
  if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
  return order;
}

export async function lockOpenOrder(tx: TenantTx, id: string) {
  const order = await lockOrder(tx, id);
  if (order.status !== 'open') throw new ConflictException({ code: 'ORDER_CLOSED' });
  return order;
}

/** An open order whose every remaining line has been paid for is finished. Call with it locked. */
export async function closeIfDone(tx: TenantTx, orderId: string): Promise<void> {
  const lines = await tx.restaurantOrderLine.findMany({
    where: { orderId, status: { not: 'cancelled' } },
    select: { status: true, qty: true, paidQty: true },
  });
  if (!lines.some((l) => l.paidQty > 0)) return;
  if (lines.some((l) => l.status === 'new' || l.paidQty < l.qty)) return;
  await tx.restaurantOrder.updateMany({
    where: { id: orderId, status: 'open' },
    data: { status: 'paid', closedAt: new Date() },
  });
}

export function audit(
  tx: TenantTx,
  ctx: Ctx,
  action: string,
  entity: string,
  entityId: string,
  after: object,
): Promise<void> {
  return writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: `restaurant.${action}`,
    entity,
    entityId,
    after,
  });
}
