import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { today } from '../projects/projects.service.js';
import { audit, type Ctx } from './common.js';
import { PlansService } from './plans.service.js';

/** The odometer or hour meter of a device, and the plans that come due by it. */
@Injectable()
export class MetersService {
  constructor(private readonly plans: PlansService) {}

  /** A reading never goes back, unless whoever manages the device says the meter changed. */
  async read(
    tx: TenantTx,
    ctx: Ctx,
    equipmentId: string,
    input: { value: string; correction?: 'replaced' | 'mistake' },
  ): Promise<{ raised: string[] }> {
    // Plans first, as where orders are raised from them.
    await tx.$executeRaw`SELECT 1 FROM maint_plans WHERE equipment_id = ${equipmentId}::uuid ORDER BY id FOR UPDATE`;
    await tx.$executeRaw`SELECT 1 FROM maint_equipment WHERE id = ${equipmentId}::uuid FOR NO KEY UPDATE`;
    const device = await tx.maintEquipment.findUnique({
      where: { id: equipmentId },
      select: { meterUnit: true, meterValue: true, isActive: true },
    });
    if (!device) throw new NotFoundException({ code: 'EQUIPMENT_NOT_FOUND' });
    if (!device.meterUnit) throw new ConflictException({ code: 'METER_UNIT_MISSING' });
    if (!device.isActive) throw new ConflictException({ code: 'EQUIPMENT_INACTIVE' });
    const before = device.meterValue?.toFixed();
    if (!input.correction && before !== undefined && compare(input.value, before) < 0) {
      throw new BadRequestException({ code: 'METER_BACKWARDS' });
    }
    const on = toDate(await today(tx, ctx.tenantId));
    await tx.maintMeterReading.create({
      data: {
        tenantId: ctx.tenantId,
        equipmentId,
        value: input.value,
        readOn: on,
        correction: input.correction !== undefined,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.maintEquipment.update({
      where: { id: equipmentId },
      data: { meterValue: input.value, meterOn: on },
      select: { id: true },
    });
    await audit(tx, ctx, 'meter.read', 'maint_equipment', equipmentId, {
      value: input.value,
      correction: input.correction ?? null,
    });
    const plans = await tx.maintPlan.findMany({
      where: { equipmentId, meterEvery: { not: null } },
    });
    const raised: string[] = [];
    for (const plan of plans) {
      const every = plan.meterEvery!.toFixed();
      const next = plan.meterNext!.toFixed();
      let moved: string | undefined;
      if (before === undefined) {
        // The first reading is where the count starts.
        moved = add(input.value, every);
      } else if (input.correction === 'replaced') {
        // What was left to cover is still left to cover.
        const left = sub(next, before);
        moved = add(input.value, compare(left, '0') > 0 ? left : '0');
      }
      if (moved !== undefined) {
        await tx.maintPlan.update({
          where: { id: plan.id },
          data: { meterNext: moved },
          select: { id: true },
        });
      } else if (compare(input.value, next) >= 0) {
        const order = await this.plans.createByMeter(tx, ctx.tenantId, plan);
        if (order) raised.push(order.id);
      }
    }
    return { raised };
  }
}
