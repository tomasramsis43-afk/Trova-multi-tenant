import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { OWNER_ROLE } from '../authz/permissions.js';
import { audit, people, type Ctx } from './common.js';
import { expectVisible, lockOrder, type Viewer } from './orders.service.js';

const MAX_SIGNATURE_BYTES = 200 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Two visits of one technician may not overlap. Call inside the change that sets them. */
export async function expectFree(
  tx: TenantTx,
  ctx: Ctx,
  orderId: string,
  assigneeId: string | null,
  visitAt: Date | null,
  minutes: number | null,
): Promise<void> {
  if (!assigneeId || !visitAt || !minutes) return;
  // Two bookings of the same person queue here, so neither misses the other.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`maint_visit:${ctx.tenantId}:${assigneeId}`}, 0))`;
  const end = new Date(visitAt.getTime() + minutes * 60_000);
  const [clash] = await tx.$queryRaw<{ number: string }[]>`
    SELECT number FROM maint_orders
     WHERE assignee_id = ${assigneeId}::uuid AND id <> ${orderId}::uuid
       AND status IN ('open', 'in_progress') AND visit_at < ${end}
       AND visit_at + visit_minutes * interval '1 minute' > ${visitAt}
     LIMIT 1`;
  if (clash) throw new ConflictException({ code: 'VISIT_CONFLICT', number: clash.number });
}

export interface VisitCard {
  id: string;
  number: string;
  title: string;
  status: string;
  urgent: boolean;
  visitAt: string | null;
  visitMinutes: number | null;
  dueDate: string | null;
  assigneeId: string | null;
  equipment: string;
  location: string | null;
  customer: { name: string; phone: string | null; address: string | null } | null;
  signed: boolean;
  quotePending: boolean;
}

/** The technicians' days, and the signature a customer gives on the work. */
@Injectable()
export class VisitsService {
  /** One day in the company's own time zone: its visits, and open work with no time yet. */
  async day(tx: TenantTx, ctx: Ctx, viewer: Viewer, date: string, assigneeId?: string) {
    // Named: the policy also shows the other companies this user belongs to.
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { timezone: true },
    });
    const ids = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM maint_orders
       WHERE status <> 'cancelled'
         AND (visit_at AT TIME ZONE ${timezone})::date = ${date}::date
         AND (${assigneeId ?? null}::uuid IS NULL OR assignee_id = ${assigneeId ?? null}::uuid)
       ORDER BY visit_at, id`;
    const scheduled = await this.cards(
      tx,
      ids.map((r) => r.id),
    );
    // Also what was booked on an earlier day and never finished.
    const missed = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM maint_orders
       WHERE status IN ('open', 'in_progress')
         AND (visit_at AT TIME ZONE ${timezone})::date < ${date}::date
         AND (${assigneeId ?? null}::uuid IS NULL OR assignee_id = ${assigneeId ?? null}::uuid)
       ORDER BY visit_at, id
       LIMIT 100`;
    const waiting = await tx.maintOrder.findMany({
      where: {
        status: { in: ['open', 'in_progress'] },
        visitAt: null,
        assigneeId,
        // What is not due for weeks does not crowd the day's list.
        OR: [{ dueDate: null }, { dueDate: { lte: addDaysTo(date, 14) } }],
      },
      select: { id: true },
      orderBy: [{ urgent: 'desc' }, { dueDate: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      take: 200,
    });
    const unscheduled = await this.cards(
      tx,
      [...missed, ...waiting].map((r) => r.id),
    );
    // The customer's number and address are for who goes there and who books it.
    const reach = (v: VisitCard): VisitCard =>
      viewer.manage || v.assigneeId === viewer.userId || !v.customer
        ? v
        : { ...v, customer: { ...v.customer, phone: null, address: null } };
    return { date, visits: scheduled.map(reach), unscheduled: unscheduled.map(reach) };
  }

  /**
   * Who does maintenance here (to book them), or for whoever only reads, the names on
   * the visits they are shown.
   */
  async technicians(tx: TenantTx, ctx: Ctx, viewer: Viewer, shown: (string | null)[]) {
    const onCards = shown.flatMap((id) => id ?? []);
    const members = viewer.manage
      ? await tx.membership.findMany({
          where: {
            tenantId: ctx.tenantId,
            status: 'active',
            expiresAt: null,
            OR: [
              { userId: { in: onCards } },
              {
                roles: {
                  some: {
                    role: {
                      OR: [
                        { key: OWNER_ROLE },
                        {
                          permissions: {
                            some: {
                              permissionKey: {
                                in: ['maintenance.orders.report', 'maintenance.orders.manage'],
                              },
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          },
          select: { userId: true },
        })
      : [];
    const ids = [...new Set([...onCards, ...members.map((m) => m.userId)])];
    const person = await people(tx, ids);
    return ids.flatMap((id) => person(id) ?? []).sort((a, b) => a.email.localeCompare(b.email));
  }

  private async cards(tx: TenantTx, ids: string[]): Promise<VisitCard[]> {
    const rows = await tx.maintOrder.findMany({
      where: { id: { in: ids } },
      include: {
        equipment: { select: { name: true, location: true } },
        signature: { select: { orderId: true } },
        quotes: { where: { status: 'pending' }, select: { id: true } },
      },
    });
    const customers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: rows.flatMap((r) => r.customerId ?? []) } },
          select: {
            id: true,
            nameAr: true,
            phone: true,
            address: true,
            street: true,
            district: true,
            city: true,
          },
        })
      ).map((c) => [c.id, c]),
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => {
      const o = byId.get(id)!;
      const c = o.customerId ? customers.get(o.customerId) : undefined;
      return {
        id: o.id,
        number: o.number,
        title: o.title,
        status: o.status,
        urgent: o.urgent,
        visitAt: o.visitAt?.toISOString() ?? null,
        visitMinutes: o.visitMinutes,
        dueDate: o.dueDate?.toISOString().slice(0, 10) ?? null,
        assigneeId: o.assigneeId,
        equipment: o.equipment.name,
        location: o.equipment.location,
        customer: c
          ? {
              name: c.nameAr,
              phone: c.phone,
              address:
                c.address ?? ([c.street, c.district, c.city].filter(Boolean).join('، ') || null),
            }
          : null,
        signed: o.signature !== null,
        quotePending: o.quotes.length > 0,
      };
    });
  }

  async sign(
    tx: TenantTx,
    ctx: Ctx,
    viewer: Viewer,
    orderId: string,
    input: { signerName: string; image: string },
    allow: (order: Awaited<ReturnType<typeof lockOrder>>) => void,
  ): Promise<void> {
    const order = await lockOrder(tx, orderId);
    expectVisible(order, viewer);
    allow(order);
    // Signed for finished work: a done order's work and parts no longer change.
    if (order.status !== 'done') throw new ConflictException({ code: 'WORK_NOT_FINISHED' });
    if (await tx.maintSignature.count({ where: { orderId } })) {
      throw new ConflictException({ code: 'ALREADY_SIGNED' });
    }
    const image = Buffer.from(input.image, 'base64');
    if (image.length > MAX_SIGNATURE_BYTES || !image.subarray(0, 8).equals(PNG)) {
      throw new BadRequestException({ code: 'SIGNATURE_INVALID' });
    }
    await tx.maintSignature.create({
      data: {
        tenantId: ctx.tenantId,
        orderId,
        signerName: input.signerName,
        image,
        takenBy: ctx.userId,
      },
      select: { orderId: true },
    });
    await audit(tx, ctx, 'order.sign', 'maint_order', orderId, { number: order.number });
  }

  /** A signature taken by mistake, taken back by who answers for the work. */
  async unsign(tx: TenantTx, ctx: Ctx, orderId: string): Promise<void> {
    const order = await lockOrder(tx, orderId);
    const signed = await tx.maintSignature.findFirst({
      where: { orderId },
      select: { signerName: true, signedAt: true },
    });
    if (!signed) throw new NotFoundException({ code: 'SIGNATURE_NOT_FOUND' });
    await tx.maintSignature.deleteMany({ where: { orderId } });
    await audit(tx, ctx, 'order.unsign', 'maint_order', orderId, {
      number: order.number,
      signerName: signed.signerName,
      signedAt: signed.signedAt.toISOString(),
    });
  }
}

const addDaysTo = (date: string, days: number): Date =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000);
