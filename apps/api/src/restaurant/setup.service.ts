import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { audit, expectBranch, type Ctx } from './common.js';

/** Lists that are only a name and a place in the order, kept the same way. */
export type NamedList = 'station' | 'section';

const LIST = {
  station: {
    model: 'restaurantStation',
    entity: 'restaurant_station',
    missing: 'STATION_NOT_FOUND',
  },
  section: {
    model: 'restaurantMenuSection',
    entity: 'restaurant_menu_section',
    missing: 'SECTION_NOT_FOUND',
  },
} as const;

/** The two models differ only in name: one narrow view of them serves both. */
interface ListModel {
  findMany(a: object): Promise<{ id: string; name: string; position: number }[]>;
  findUnique(a: object): Promise<{ id: string; name: string } | null>;
  aggregate(a: object): Promise<{ _max: { position: number | null } }>;
  create(a: object): Promise<{ id: string }>;
  update(a: object): Promise<unknown>;
  delete(a: object): Promise<unknown>;
}

/** The whole list in its new order, or nothing: someone else may have changed it meanwhile. */
function checkOrder(ids: string[], have: { id: string }[]): void {
  const wanted = new Set(ids);
  if (
    wanted.size !== ids.length ||
    ids.length !== have.length ||
    !have.every((h) => wanted.has(h.id))
  ) {
    throw new ConflictException({ code: 'LIST_CHANGED' });
  }
}

/** Areas, tables, kitchen stations and menu sections. */
@Injectable()
export class SetupService {
  // ---------- stations and sections ----------

  private list(tx: TenantTx, kind: NamedList): ListModel {
    return tx[LIST[kind].model] as unknown as ListModel;
  }

  all(tx: TenantTx, kind: NamedList) {
    return this.list(tx, kind).findMany({
      select: { id: true, name: true, position: true },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });
  }

  private async named(tx: TenantTx, kind: NamedList, id: string) {
    const row = await this.list(tx, kind).findUnique({
      where: { id },
      select: { id: true, name: true },
    });
    if (!row) throw new NotFoundException({ code: LIST[kind].missing });
    return row;
  }

  async add(tx: TenantTx, ctx: Ctx, kind: NamedList, name: string) {
    const stats = await this.list(tx, kind).aggregate({ _max: { position: true } });
    const row = await this.list(tx, kind).create({
      data: { tenantId: ctx.tenantId, name, position: (stats._max.position ?? -1) + 1 },
      select: { id: true },
    });
    await audit(tx, ctx, `${kind}.create`, LIST[kind].entity, row.id, { name });
    return row;
  }

  async rename(tx: TenantTx, ctx: Ctx, kind: NamedList, id: string, name: string) {
    await this.named(tx, kind, id);
    await this.list(tx, kind).update({ where: { id }, data: { name }, select: { id: true } });
    await audit(tx, ctx, `${kind}.update`, LIST[kind].entity, id, { name });
  }

  async reorder(tx: TenantTx, ctx: Ctx, kind: NamedList, ids: string[]) {
    checkOrder(ids, await this.all(tx, kind));
    for (const [position, id] of ids.entries()) {
      await this.list(tx, kind).update({ where: { id }, data: { position }, select: { id: true } });
    }
    await audit(tx, ctx, `${kind}.order`, 'tenant', ctx.tenantId, { ids });
  }

  async remove(tx: TenantTx, ctx: Ctx, kind: NamedList, id: string) {
    const row = await this.named(tx, kind, id);
    if (kind === 'section') {
      if ((await tx.restaurantMenuItem.count({ where: { sectionId: id } })) > 0) {
        throw new ConflictException({ code: 'SECTION_IN_USE' });
      }
    } else {
      const cooking = await tx.restaurantOrderLine.count({
        where: {
          stationId: id,
          status: { in: ['sent', 'preparing'] },
          order: { status: { not: 'cancelled' } },
        },
      });
      if (cooking > 0) throw new ConflictException({ code: 'STATION_IN_USE' });
      await tx.restaurantMenuItem.updateMany({
        where: { stationId: id },
        data: { stationId: null },
      });
      // Unsent lines would otherwise go to a kitchen screen nobody can pick.
      await tx.restaurantOrderLine.updateMany({
        where: { stationId: id, status: 'new' },
        data: { stationId: null },
      });
    }
    await this.list(tx, kind).delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, `${kind}.delete`, LIST[kind].entity, id, { name: row.name });
  }

  // ---------- areas ----------

  private async area(tx: TenantTx, id: string) {
    const area = await tx.restaurantArea.findUnique({ where: { id } });
    if (!area) throw new NotFoundException({ code: 'AREA_NOT_FOUND' });
    return area;
  }

  async addArea(tx: TenantTx, ctx: Ctx, branchId: string, name: string) {
    await expectBranch(tx, branchId);
    const stats = await tx.restaurantArea.aggregate({
      where: { branchId },
      _max: { position: true },
    });
    const row = await tx.restaurantArea.create({
      data: {
        tenantId: ctx.tenantId,
        branchId,
        name,
        position: (stats._max.position ?? -1) + 1,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'area.create', 'restaurant_area', row.id, { name, branchId });
    return row;
  }

  async renameArea(tx: TenantTx, ctx: Ctx, id: string, name: string) {
    await this.area(tx, id);
    await tx.restaurantArea.update({ where: { id }, data: { name }, select: { id: true } });
    await audit(tx, ctx, 'area.update', 'restaurant_area', id, { name });
  }

  /** The areas of one branch, all of them. */
  async orderAreas(tx: TenantTx, ctx: Ctx, ids: string[]) {
    const first = await this.area(tx, ids[0]!);
    checkOrder(
      ids,
      await tx.restaurantArea.findMany({
        where: { branchId: first.branchId },
        select: { id: true },
      }),
    );
    for (const [position, id] of ids.entries()) {
      await tx.restaurantArea.update({ where: { id }, data: { position }, select: { id: true } });
    }
    await audit(tx, ctx, 'area.order', 'tenant', ctx.tenantId, { ids });
  }

  async removeArea(tx: TenantTx, ctx: Ctx, id: string) {
    const area = await this.area(tx, id);
    if ((await tx.restaurantTable.count({ where: { areaId: id } })) > 0) {
      throw new ConflictException({ code: 'AREA_IN_USE' });
    }
    await tx.restaurantArea.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'area.delete', 'restaurant_area', id, { name: area.name });
  }

  // ---------- tables ----------

  /** Locked, so that an order cannot open on it while it changes. */
  private async table(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM restaurant_tables WHERE id = ${id}::uuid FOR UPDATE`;
    const table = await tx.restaurantTable.findUnique({
      where: { id },
      include: { area: { select: { branchId: true } } },
    });
    if (!table) throw new NotFoundException({ code: 'TABLE_NOT_FOUND' });
    return table;
  }

  private async nextInArea(tx: TenantTx, areaId: string): Promise<number> {
    const stats = await tx.restaurantTable.aggregate({
      where: { areaId },
      _max: { position: true },
    });
    return (stats._max.position ?? -1) + 1;
  }

  async addTable(tx: TenantTx, ctx: Ctx, input: { areaId: string; name: string; seats: number }) {
    await this.area(tx, input.areaId);
    const row = await tx.restaurantTable.create({
      data: {
        ...input,
        tenantId: ctx.tenantId,
        position: await this.nextInArea(tx, input.areaId),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'table.create', 'restaurant_table', row.id, input);
    return row;
  }

  async updateTable(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    patch: { name?: string; seats?: number; isActive?: boolean; areaId?: string },
  ) {
    const table = await this.table(tx, id);
    let position: number | undefined;
    if (patch.areaId && patch.areaId !== table.areaId) {
      const area = await this.area(tx, patch.areaId);
      if (area.branchId !== table.area.branchId) {
        throw new BadRequestException({ code: 'AREA_OTHER_BRANCH' });
      }
      position = await this.nextInArea(tx, area.id);
    }
    if (
      patch.isActive === false &&
      (await tx.restaurantOrder.count({ where: { tableId: id, status: 'open' } })) > 0
    ) {
      throw new ConflictException({ code: 'TABLE_BUSY' });
    }
    await tx.restaurantTable.update({
      where: { id },
      data: { ...patch, position },
      select: { id: true },
    });
    await audit(tx, ctx, 'table.update', 'restaurant_table', id, patch);
  }

  async removeTable(tx: TenantTx, ctx: Ctx, id: string) {
    const table = await this.table(tx, id);
    if ((await tx.restaurantOrder.count({ where: { tableId: id } })) > 0) {
      throw new ConflictException({ code: 'TABLE_IN_USE' });
    }
    await tx.restaurantTable.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'table.delete', 'restaurant_table', id, { name: table.name });
  }
}
