import type { TenantTx } from '@trova/db';

export interface ReorderRow {
  itemId: string;
  sku: string;
  name: string;
  unit: string;
  onHand: string;
  sold: string;
  onOrder: string;
  /** In the base unit, whole. */
  suggested: string;
  /** The largest whole pack of the item, if it has one. */
  packUnit: string | null;
  packFactor: string | null;
  /** The latest posted purchase: its supplier, price of one base unit before tax, and tax. */
  supplierId: string | null;
  supplier: string | null;
  price: string | null;
  taxCodeId: string | null;
}

/**
 * The medicines of one warehouse that will not last `cover` days at the pace of the last `days`
 * days, or are below their reorder level. Expired batches are not stock; what is on a confirmed
 * order and not yet received is not ordered again.
 */
export function reorderRows(
  tx: TenantTx,
  today: string,
  q: { warehouseId: string; days: number; cover: number },
  /** The branches whose purchases the caller may see, or null for all of them. */
  branches: string[] | null,
): Promise<ReorderRow[]> {
  return tx.$queryRaw<ReorderRow[]>`
    WITH sold AS (
      SELECT m.item_id, -sum(m.qty) AS qty FROM stock_moves m
       WHERE m.warehouse_id = ${q.warehouseId}::uuid
         AND m.kind IN ('sale_issue', 'internal_use', 'return_in')
         AND m.date > ${today}::date - ${q.days}::int AND m.date <= ${today}::date
       GROUP BY m.item_id
    ), expired AS (
      SELECT l.item_id, sum(l.qty) AS qty FROM (
        SELECT m.item_id, sum(m.qty) AS qty FROM stock_moves m
         WHERE m.warehouse_id = ${q.warehouseId}::uuid AND m.lot_code IS NOT NULL
         GROUP BY m.item_id, m.lot_code
        HAVING sum(m.qty) > 0 AND max(m.expiry_date) < ${today}::date) l
       GROUP BY l.item_id
    ), ordered AS (
      SELECT l.item_id, sum(greatest(l.qty - COALESCE(r.qty, 0), 0)) AS qty
        FROM purchase_orders o
        JOIN purchase_order_lines l ON l.order_id = o.id
        LEFT JOIN (
          SELECT g.order_line_id, sum(g.qty) AS qty
            FROM goods_receipt_lines g
            JOIN goods_receipts n ON n.id = g.receipt_id
           WHERE n.status = 'posted'
           GROUP BY g.order_line_id
        ) r ON r.order_line_id = l.id
       -- A draft made from this screen counts too, so that it is not ordered twice.
       WHERE o.status IN ('draft', 'pending_approval', 'confirmed') AND o.warehouse_id = ${q.warehouseId}::uuid
       GROUP BY l.item_id
    ), stock AS (
      SELECT i.id, i.sku, i.name_ar, i.base_unit,
             COALESCE(b.qty, 0) - COALESCE(e.qty, 0) AS held,
             greatest(COALESCE(s.qty, 0), 0) AS sold,
             COALESCE(o.qty, 0) AS ordered,
             greatest(ceil(greatest(COALESCE(s.qty, 0), 0) * ${q.cover}::int / ${q.days}::int),
                      COALESCE(i.reorder_level, 0)) AS target
        FROM items i
        JOIN drug_infos d ON d.item_id = i.id
        LEFT JOIN stock_balances b ON b.item_id = i.id AND b.warehouse_id = ${q.warehouseId}::uuid
        LEFT JOIN expired e ON e.item_id = i.id
        LEFT JOIN sold s ON s.item_id = i.id
        LEFT JOIN ordered o ON o.item_id = i.id
       WHERE i.is_active AND i.is_stocked
    )
    SELECT x.id AS "itemId", x.sku, x.name_ar AS name, x.base_unit AS unit,
           x.held::text AS "onHand", x.sold::text AS sold, x.ordered::text AS "onOrder",
           ceil(x.target - x.held - x.ordered)::text AS suggested,
           u.unit AS "packUnit", u.factor::text AS "packFactor",
           p.supplier_id AS "supplierId", p.supplier, p.price::text AS price,
           p.tax_code_id AS "taxCodeId"
      FROM stock x
      LEFT JOIN LATERAL (
        SELECT unit, factor FROM item_units
         WHERE item_id = x.id AND factor > 1 AND factor = trunc(factor)
         ORDER BY factor DESC LIMIT 1) u ON true
      LEFT JOIN LATERAL (
        SELECT h.supplier_id, c.name_ar AS supplier, round(l.net / NULLIF(l.qty, 0), 6) AS price,
               t.id AS tax_code_id
          FROM purchase_invoice_lines l
          JOIN purchase_invoices h ON h.id = l.invoice_id AND h.status = 'posted'
          JOIN suppliers c ON c.id = h.supplier_id AND c.is_active
          LEFT JOIN tax_codes t ON t.id = l.tax_code_id AND t.is_active
         -- A free (bonus) line says nothing about the price.
         WHERE l.item_id = x.id AND l.net > 0
           AND (${branches}::uuid[] IS NULL OR h.branch_id = ANY (${branches}::uuid[]))
         ORDER BY h.date DESC, h.posted_at DESC, l.line_no DESC LIMIT 1) p ON true
     WHERE x.target - x.held - x.ordered > 0
     ORDER BY x.name_ar, x.sku
     LIMIT 500`;
}
