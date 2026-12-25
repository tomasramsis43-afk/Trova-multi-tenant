import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { fmt } from '../accounting/dates.js';
import { expectBranch } from '../restaurant/common.js';
import type { Ctx } from './common.js';
import { EquipmentService } from './equipment.service.js';
import { OrdersService } from './orders.service.js';

export interface ReceiveInput {
  requestId: string;
  customerId: string;
  branchId: string;
  /** Set for a device already on record; `name` and `serialNo` describe a new one. */
  equipmentId?: string;
  name?: string;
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
    const { requestId: id, customerId, branchId, equipmentId, name, serialNo } = input;
    const { title, urgent, dueDate } = input;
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
        (equipmentId
          ? earlier.equipmentId === equipmentId.toLowerCase()
          : earlier.equipment.name === name &&
            (earlier.equipment.serialNo ?? undefined) === serialNo) &&
        earlier.title === title &&
        earlier.urgent === (urgent ?? false) &&
        (earlier.dueDate ? fmt(earlier.dueDate) : undefined) === dueDate;
      if (!same) throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      return { id };
    }
    const deviceId = equipmentId
      ? await this.returning(tx, ctx, equipmentId, customerId, branchId)
      : (await this.equipment.create(tx, ctx, { name: name!, branchId, customerId, serialNo })).id;
    return this.orders.report(tx, ctx, { id, equipmentId: deviceId, title, urgent, dueDate });
  }

  /** The customer's own device, back again: it is now at the branch that took it in. */
  private async returning(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    customerId: string,
    branchId: string,
  ): Promise<string> {
    await this.equipment.lock(tx, id);
    const device = await tx.maintEquipment.findUnique({
      where: { id },
      select: { customerId: true, branchId: true },
    });
    if (!device || device.customerId !== customerId.toLowerCase()) {
      throw new NotFoundException({ code: 'EQUIPMENT_NOT_FOUND' });
    }
    await this.equipment.expectCustomer(tx, customerId);
    await expectBranch(tx, branchId);
    if (device.branchId !== branchId.toLowerCase()) {
      await this.equipment.update(tx, ctx, id, { branchId });
    }
    return id;
  }
}
