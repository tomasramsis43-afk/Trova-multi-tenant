import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import type { BranchScope } from '../authz/branch-scope.js';
import { warehouseIds } from '../authz/branch-docs.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';
import { anyControlled, saveRx, type Rx } from './rx.js';

const MOST = 2000;

export interface RegisterRow {
  id: string;
  date: string;
  kind: string;
  number: string | null;
  warehouse: string;
  lotCode: string | null;
  /** The customer of a sale or the supplier of a purchase. */
  party: string | null;
  qtyIn: string | null;
  qtyOut: string | null;
  balance: string;
  /** The sales invoice the prescription data belongs to; null for any other movement. */
  invoiceId: string | null;
  rxNumber: string | null;
  doctor: string | null;
  recipientName: string | null;
  recipientId: string | null;
  missing: boolean;
  /** The values that corrections replaced, oldest first. */
  history: ({ at: string } & Partial<Record<string, string>>)[] | null;
}

/** The controlled medicines register: every movement of one medicine with the balance after it. */
@Injectable()
export class RegisterService {
  async drugs(tx: TenantTx, scope: BranchScope) {
    const own = (await warehouseIds(tx, scope)) ?? null;
    return tx.$queryRaw<
      { itemId: string; name: string; unit: string; ingredient: string; qty: string }[]
    >`
      SELECT i.id AS "itemId", i.name_ar AS name, i.base_unit AS unit, d.ingredient,
             COALESCE((SELECT sum(b.qty) FROM stock_balances b
                        WHERE b.item_id = i.id
                          AND (${own}::uuid[] IS NULL OR b.warehouse_id = ANY (${own}::uuid[]))),
                      0)::text AS qty
        FROM drug_infos d JOIN items i ON i.id = d.item_id
       WHERE d.controlled
       ORDER BY i.name_ar, i.sku`;
  }

  async register(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    q: { itemId: string; from: string; to: string },
  ) {
    if (q.from > q.to) throw new BadRequestException({ code: 'DATE_RANGE' });
    const item = await tx.item.findFirst({
      where: { id: q.itemId, drugInfo: { is: { controlled: true } } },
      select: { nameAr: true, baseUnit: true },
    });
    if (!item) throw new NotFoundException({ code: 'DRUG_NOT_FOUND' });
    const own = (await warehouseIds(tx, scope)) ?? null;
    const [{ opening, closing } = { opening: '0', closing: '0' }] = await tx.$queryRaw<
      { opening: string; closing: string }[]
    >`
      SELECT COALESCE(sum(qty) FILTER (WHERE date < ${q.from}::date), 0)::text AS opening,
             COALESCE(sum(qty), 0)::text AS closing
        FROM stock_moves
       WHERE item_id = ${q.itemId}::uuid AND date <= ${q.to}::date
         AND (${own}::uuid[] IS NULL OR warehouse_id = ANY (${own}::uuid[]))`;
    const rows = await tx.$queryRaw<RegisterRow[]>`
      WITH moves AS (
        SELECT m.*, sum(m.qty) OVER (ORDER BY m.date, m.created_at, m.id) AS balance
          FROM stock_moves m
         WHERE m.item_id = ${q.itemId}::uuid AND m.date <= ${q.to}::date AND m.qty <> 0
           AND (${own}::uuid[] IS NULL OR m.warehouse_id = ANY (${own}::uuid[]))
      )
      SELECT m.id, m.date::text AS date, m.kind::text AS kind,
             COALESCE(si.number, cn.number, pi.number, gr.number, sa.number, st.number, pr.number)
               AS number,
             w.name_ar AS warehouse, m.lot_code AS "lotCode",
             COALESCE(c.name_ar, sp.name_ar, gs.name_ar) AS party,
             CASE WHEN m.qty > 0 THEN m.qty::text END AS "qtyIn",
             CASE WHEN m.qty < 0 THEN (-m.qty)::text END AS "qtyOut",
             m.balance::text AS balance,
             COALESCE(si.id, cn.invoice_id) AS "invoiceId",
             r.rx_number AS "rxNumber", r.doctor, r.recipient_name AS "recipientName",
             r.recipient_id AS "recipientId", r.history,
             (si.id IS NOT NULL AND m.qty < 0
               AND (r.rx_number IS NULL OR r.doctor IS NULL OR r.recipient_name IS NULL
                    OR r.recipient_id IS NULL)) AS missing
        FROM moves m
        JOIN warehouses w ON w.id = m.warehouse_id
        LEFT JOIN sales_invoices si ON m.source_type = 'sales_invoice' AND si.id::text = m.source_id
        LEFT JOIN sales_credit_notes cn
          ON m.source_type = 'sales_credit_note' AND cn.id::text = m.source_id
        LEFT JOIN purchase_invoices pi
          ON m.source_type = 'purchase_invoice' AND pi.id::text = m.source_id
        LEFT JOIN goods_receipts gr ON m.source_type = 'goods_receipt' AND gr.id::text = m.source_id
        LEFT JOIN suppliers gs ON gs.id = gr.supplier_id
        LEFT JOIN stock_adjustments sa
          ON m.source_type IN ('stock_adjustment', 'stock_adjustment_reversal')
         AND sa.id::text = m.source_id
        LEFT JOIN stock_transfers st ON m.source_type = 'stock_transfer' AND st.id::text = m.source_id
        LEFT JOIN purchase_returns pr ON m.source_type = 'purchase_return' AND pr.id::text = m.source_id
        LEFT JOIN customers c ON c.id = si.customer_id
        LEFT JOIN suppliers sp ON sp.id = pi.supplier_id
        LEFT JOIN pharmacy_rx_records r ON r.invoice_id = COALESCE(si.id, cn.invoice_id)
       WHERE m.date >= ${q.from}::date
       ORDER BY m.date, m.created_at, m.id
       LIMIT ${MOST + 1}::int`;
    if (rows.length > MOST) throw new BadRequestException({ code: 'RANGE_TOO_LARGE' });
    // Recipients' names and ids leave the screen with this list: who read it is kept.
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'pharmacy.register.view',
      entity: 'item',
      entityId: q.itemId,
      after: { from: q.from, to: q.to },
    });
    return { name: item.nameAr, unit: item.baseUnit, opening, closing, rows };
  }

  /** The data of a sale made without it (from the sales screen, or an older till). */
  async complete(tx: TenantTx, ctx: Ctx, scope: BranchScope, invoiceId: string, rx: Rx) {
    const invoice = await tx.salesInvoice.findFirst({
      where: {
        id: invoiceId,
        status: 'posted',
        ...(scope.kind === 'company' ? {} : { branchId: { in: [...scope.ids] } }),
      },
      select: { id: true, lines: { select: { itemId: true } } },
    });
    const items = invoice?.lines.flatMap((l) => l.itemId ?? []) ?? [];
    if (!invoice || !(await anyControlled(tx, items))) {
      throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    }
    await saveRx(tx, ctx, invoiceId, rx);
    // Ids only: the recipient's details never go into the audit log.
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'pharmacy.register.complete',
      entity: 'sales_invoice',
      entityId: invoiceId,
      after: {},
    });
    return { invoiceId };
  }
}
