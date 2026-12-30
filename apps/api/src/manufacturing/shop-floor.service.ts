import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { audit, type Ctx } from './common.js';

export type StepAction = 'start' | 'pause' | 'done';

/** One forgotten timer must not become a week of labour. */
export const MAX_SESSION_MINUTES = 1440;

export const sessionMinutes = (since: Date, now = new Date()): number =>
  Math.min(Math.max((now.getTime() - since.getTime()) / 60_000, 0), MAX_SESSION_MINUTES);

/** What the floor works on: the steps of released orders, with no costs anywhere. */
@Injectable()
export class ShopFloorService {
  async list(tx: TenantTx) {
    const orders = await tx.mfgOrder.findMany({
      where: { status: 'in_progress', steps: { some: {} } },
      select: {
        id: true,
        number: true,
        plannedQty: true,
        item: { select: { nameAr: true, baseUnit: true } },
        steps: { orderBy: { no: 'asc' } },
      },
      orderBy: [{ plannedDate: 'asc' }, { number: 'asc' }],
      take: 200,
    });
    const centres = await tx.mfgWorkCentre.findMany({
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    return {
      centres,
      orders: orders.map((o) => ({
        id: o.id,
        number: o.number,
        product: o.item.nameAr,
        unit: o.item.baseUnit,
        qty: o.plannedQty.toFixed(),
        steps: o.steps.map((s) => ({
          no: s.no,
          name: s.name,
          workCentreId: s.workCentreId,
          plannedMinutes: s.plannedMinutes.toFixed(),
          spentMinutes: s.spentMinutes.toFixed(),
          runningSince: s.runningSince?.toISOString() ?? null,
          done: s.doneAt !== null,
        })),
      })),
    };
  }

  async act(
    tx: TenantTx,
    ctx: Ctx,
    orderId: string,
    no: number,
    action: StepAction,
  ): Promise<{ ok: true }> {
    await tx.$executeRaw`SELECT 1 FROM mfg_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    const step = await tx.mfgOrderStep.findFirst({
      where: { orderId, no },
      include: { order: { select: { status: true, number: true } } },
    });
    if (!step) throw new NotFoundException({ code: 'STEP_NOT_FOUND' });
    if (step.order.status !== 'in_progress') {
      throw new ConflictException({ code: 'ORDER_NOT_STARTED' });
    }
    if (action === 'start' && step.runningSince) return { ok: true };
    if (action === 'pause' && !step.runningSince) return { ok: true };
    const spent =
      Number(step.spentMinutes) + (step.runningSince ? sessionMinutes(step.runningSince) : 0);
    await tx.mfgOrderStep.updateMany({
      where: { orderId, no },
      data: {
        spentMinutes: spent.toFixed(2),
        runningSince: action === 'start' ? new Date() : null,
        // Starting a finished step again reopens it.
        doneAt: action === 'done' ? new Date() : null,
        workerId: ctx.userId,
      },
    });
    await audit(tx, ctx, `step.${action}`, 'mfg_order', orderId, {
      number: step.order.number,
      step: no,
    });
    return { ok: true };
  }
}
