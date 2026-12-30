import { ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';

/**
 * A subcontractor's posted bill cleared absorbed costs that only this order will ever put back.
 * The order cannot be dropped or change hands until that bill is returned.
 */
export async function assertNoSubcontractBill(tx: TenantTx, orderId: string): Promise<void> {
  const [row] = await tx.$queryRaw<{ billed: boolean }[]>`
    SELECT coalesce(sum(l.net - coalesce((
             SELECT sum(rl.net) FROM purchase_returns r
               JOIN purchase_return_lines rl ON rl.tenant_id = r.tenant_id AND rl.return_id = r.id
              WHERE r.tenant_id = v.tenant_id AND r.invoice_id = v.id AND r.status = 'posted'
                AND rl.invoice_line_no = l.line_no), 0)), 0) > 0 AS billed
      FROM purchase_invoices v
      JOIN purchase_invoice_lines l ON l.tenant_id = v.tenant_id AND l.invoice_id = v.id
      JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id AND NOT i.is_stocked
     WHERE v.mfg_order_id = ${orderId}::uuid AND v.status = 'posted'`;
  if (row?.billed) throw new ConflictException({ code: 'ORDER_HAS_SUBCONTRACT_INVOICE' });
}
