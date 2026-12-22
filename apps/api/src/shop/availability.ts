import { Prisma, type TenantTx } from '@trova/db';

/**
 * What can still be sold from the shop's warehouse: the balance, less what accepted orders
 * are holding until their invoice posts and takes the goods out. One query for many items.
 */
export async function availability(
  tx: TenantTx,
  warehouseId: string,
  itemIds: string[],
  excludeOrderId?: string,
): Promise<Map<string, string>> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return new Map();
  const except = excludeOrderId ? Prisma.sql`AND o.id <> ${excludeOrderId}::uuid` : Prisma.empty;
  const rows = await tx.$queryRaw<{ itemId: string; qty: string }[]>`
    SELECT i.id AS "itemId", (COALESCE(b.qty, 0) - COALESCE(r.qty, 0))::text AS qty
      FROM items i
      LEFT JOIN stock_balances b
        ON b.tenant_id = i.tenant_id AND b.item_id = i.id AND b.warehouse_id = ${warehouseId}::uuid
      LEFT JOIN (
        SELECT l.item_id, sum(l.qty) AS qty
          FROM shop_order_lines l
          JOIN shop_orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
          JOIN sales_orders s ON s.tenant_id = o.tenant_id AND s.id = o.sales_order_id
          LEFT JOIN sales_invoices v ON v.tenant_id = s.tenant_id AND v.id = s.invoice_id
         WHERE o.status IN ('accepted', 'shipped', 'delivered')
           AND o.warehouse_id = ${warehouseId}::uuid
           AND s.status IN ('pending_approval', 'confirmed', 'converted')
           AND (v.id IS NULL OR v.status <> 'posted')
           AND l.item_id = ANY(${ids}::uuid[])
           ${except}
         GROUP BY l.item_id
      ) r ON r.item_id = i.id
     WHERE i.id = ANY(${ids}::uuid[])`;
  return new Map(rows.map((r) => [r.itemId, r.qty]));
}
