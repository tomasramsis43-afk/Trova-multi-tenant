import { ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { fmt } from '../accounting/dates.js';
import type { Ctx } from './common.js';
import { EquipmentService } from './equipment.service.js';
import { OrdersService } from './orders.service.js';

export interface ReceiveInput {
  requestId: string;
  customerId: string;
  branchId: string;
  name: string;
  serialNo?: string;
  title: string;
  urgent?: boolean;
  dueDate?: string;
}

/** A customer's device taken in: the record of it and its order, written together or not at all. */
@Injectable()
export class ReceiveService {
  constructor(
    private readonly equipment: EquipmentService,
    private readonly orders: OrdersService,
  ) {}

  /** The order takes the request's id, so sending the request again finds it. */
  async receive(tx: TenantTx, ctx: Ctx, input: ReceiveInput): Promise<{ id: string }> {
    const { requestId: id, customerId, branchId, name, serialNo, title, urgent, dueDate } = input;
    // Two sends of the same request queue here, so the second one finds the first.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`maint_receive:${ctx.tenantId}:${id}`}, 0))`;
    const earlier = await tx.maintOrder.findUnique({
      where: { id },
      include: { equipment: { select: { name: true, serialNo: true } } },
    });
    if (earlier) {
      const same =
        earlier.reportedBy === ctx.userId &&
        earlier.customerId === customerId &&
        earlier.branchId === branchId &&
        earlier.equipment.name === name &&
        (earlier.equipment.serialNo ?? undefined) === serialNo &&
        earlier.title === title &&
        earlier.urgent === (urgent ?? false) &&
        (earlier.dueDate ? fmt(earlier.dueDate) : undefined) === dueDate;
      if (!same) throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      return { id };
    }
    const device = await this.equipment.create(tx, ctx, { name, branchId, customerId, serialNo });
    return this.orders.report(tx, ctx, { id, equipmentId: device.id, title, urgent, dueDate });
  }
}
