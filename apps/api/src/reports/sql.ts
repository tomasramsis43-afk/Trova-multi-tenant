import { Prisma } from '@trova/db';

/**
 * Posted sales invoices with what counts of each: `net` before tax and `total` with it, both
 * less credit notes, and `open` what is still owed. Join it on `id`.
 */
export const BILLS = Prisma.sql`(
  SELECT i.id, i.number, i.date, i.branch_id, i.customer_id,
         i.net_total - coalesce(c.net, 0) AS net,
         i.total - coalesce(c.total, 0) AS total,
         greatest(i.total - coalesce(c.settled, 0) - coalesce(p.paid, 0), 0) AS open
    FROM sales_invoices i
    LEFT JOIN LATERAL (
      SELECT sum(n.net_total) AS net, sum(n.total) AS total,
             sum(coalesce(n.settled_base, n.total)) AS settled
        FROM sales_credit_notes n
       WHERE n.tenant_id = i.tenant_id AND n.invoice_id = i.id AND n.status = 'posted'
    ) c ON true
    LEFT JOIN LATERAL (
      SELECT sum(a.amount) AS paid
        FROM sales_receipt_allocations a
       WHERE a.tenant_id = i.tenant_id AND a.invoice_id = i.id
         AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v
                          WHERE v.tenant_id = a.tenant_id AND v.receipt_id = a.receipt_id)
    ) p ON true
   WHERE i.status = 'posted')`;

/** A share of a whole as a percentage with one decimal; null when there is no whole. */
export const percent = (part: Prisma.Sql, whole: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`round(100.0 * (${part}) / nullif(${whole}, 0), 1)::text`;
