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
        -- What each accepted order still has in the warehouse: ordered, less what its posted
        -- invoices (it may have several) have already taken out.
        SELECT w.item_id, sum(greatest(w.qty - COALESCE(p.qty, 0), 0)) AS qty
          FROM (
            SELECT s.tenant_id, s.id, s.invoice_id, s.status, l.item_id, sum(l.qty) AS qty
              FROM shop_order_lines l
              JOIN shop_orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
              JOIN sales_orders s ON s.tenant_id = o.tenant_id AND s.id = o.sales_order_id
             WHERE o.status IN ('accepted', 'shipped', 'delivered')
               AND o.warehouse_id = ${warehouseId}::uuid
               AND s.status IN ('pending_approval', 'confirmed', 'converted')
               AND l.item_id = ANY(${ids}::uuid[])
               ${except}
             GROUP BY s.tenant_id, s.id, s.invoice_id, s.status, l.item_id
          ) w
          LEFT JOIN LATERAL (
            SELECT sum(vl.qty) AS qty
              FROM sales_invoices v
              JOIN sales_invoice_lines vl ON vl.tenant_id = v.tenant_id AND vl.invoice_id = v.id
             WHERE v.tenant_id = w.tenant_id
               AND v.status = 'posted'
               AND vl.item_id = w.item_id
               AND (v.id = w.invoice_id OR v.id IN (
                 SELECT invoice_id FROM sales_order_invoices
                  WHERE tenant_id = w.tenant_id AND order_id = w.id))
          ) p ON true
         -- Fully invoiced and the last invoice posted: nothing is held, even if it was edited.
         WHERE NOT (w.status = 'converted' AND EXISTS (
                 SELECT 1 FROM sales_invoices last
                  WHERE last.tenant_id = w.tenant_id AND last.id = w.invoice_id
                    AND last.status = 'posted'))
         GROUP BY w.item_id
      ) r ON r.item_id = i.id
     WHERE i.id = ANY(${ids}::uuid[])`;
  return new Map(rows.map((r) => [r.itemId, r.qty]));
}
