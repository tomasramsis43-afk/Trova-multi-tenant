import { BadRequestException, NotFoundException, type HttpException } from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { inBranchScope, type BranchScope } from './branch-scope.js';

// What a branch-scoped route asks before it touches a document. A company-wide caller passes
// straight through, so that the route behaves as it did before it opted in.

/** Tables whose rows carry `branch_id`. */
export type BranchTable =
  | 'stock_adjustments'
  | 'purchase_orders'
  | 'goods_receipts'
  | 'purchase_invoices'
  | 'purchase_returns'
  | 'purchase_requests'
  | 'supplier_payments'
  | 'pos_devices'
  | 'restaurant_orders'
  | 'restaurant_areas'
  | 'restaurant_delivery_zones'
  | 'restaurant_qr_requests'
  | 'restaurant_drivers';

/** Where the branch of a row is found when it has none of its own. */
const VIA = {
  stock_counts: Prisma.sql`SELECT w.branch_id FROM stock_counts x
    JOIN warehouses w ON w.id = x.warehouse_id`,
  pos_shifts: Prisma.sql`SELECT d.branch_id FROM pos_shifts x
    JOIN pos_devices d ON d.id = x.device_id`,
  pos_sales: Prisma.sql`SELECT d.branch_id FROM pos_sales x
    JOIN pos_devices d ON d.id = x.device_id`,
  restaurant_tables: Prisma.sql`SELECT a.branch_id FROM restaurant_tables x
    JOIN restaurant_areas a ON a.id = x.area_id`,
};

/**
 * A document of a branch outside the scope answers exactly like a missing one. The row is
 * locked (`lock`), so that it cannot move to another branch before the caller has changed it.
 */
export async function requireOwn(
  tx: TenantTx,
  scope: BranchScope,
  table: BranchTable | keyof typeof VIA,
  id: string,
  code: string,
  lock = true,
): Promise<void> {
  if (scope.kind === 'company') return;
  const from =
    table in VIA
      ? VIA[table as keyof typeof VIA]
      : Prisma.sql`SELECT x.branch_id FROM ${Prisma.raw(table)} x`;
  const [row] = await tx.$queryRaw<{ branch_id: string }[]>(
    Prisma.sql`${from} WHERE x.id = ${id}::uuid ${lock ? Prisma.sql`FOR UPDATE OF x` : Prisma.empty}`,
  );
  if (!row || !inBranchScope(scope, row.branch_id)) throw new NotFoundException({ code });
}

/** The warehouse a document is made in. `refusal` is what the route says of a missing one. */
export async function requireWarehouse(
  tx: TenantTx,
  scope: BranchScope,
  id: string,
  refusal: (body: object) => HttpException = (body) => new BadRequestException(body),
): Promise<void> {
  if (scope.kind === 'company') return;
  const w = await tx.warehouse.findUnique({ where: { id }, select: { branchId: true } });
  if (!w || !inBranchScope(scope, w.branchId)) throw refusal({ code: 'WAREHOUSE_NOT_FOUND' });
}

/** The warehouses within reach, to filter by; undefined for the whole company. */
export async function warehouseIds(
  tx: TenantTx,
  scope: BranchScope,
): Promise<string[] | undefined> {
  if (scope.kind === 'company') return undefined;
  const rows = await tx.warehouse.findMany({
    where: { branchId: { in: [...scope.ids] } },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/** The POS devices within reach, likewise. */
export async function deviceIds(tx: TenantTx, scope: BranchScope): Promise<string[] | undefined> {
  if (scope.kind === 'company') return undefined;
  const rows = await tx.posDevice.findMany({
    where: { branchId: { in: [...scope.ids] } },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}
