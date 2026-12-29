-- Correcting a posted sales invoice: it is credited in full and a copy of it is opened as a draft.
-- One row links the two, and the money taken off the old invoice is kept to be put on the new one.
CREATE TABLE "sales_invoice_corrections" (
    "tenant_id" UUID NOT NULL,
    "old_invoice_id" UUID NOT NULL,
    -- Emptied when the draft is deleted: the money then stays as the customer's credit.
    "new_invoice_id" UUID,
    "credit_note_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_invoice_corrections_pkey" PRIMARY KEY ("tenant_id", "old_invoice_id"),
    CONSTRAINT "sales_invoice_corrections_old_fkey" FOREIGN KEY ("tenant_id", "old_invoice_id")
        REFERENCES "sales_invoices"("tenant_id", "id"),
    CONSTRAINT "sales_invoice_corrections_new_fkey" FOREIGN KEY ("tenant_id", "new_invoice_id")
        REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE SET NULL ("new_invoice_id"),
    CONSTRAINT "sales_invoice_corrections_note_fkey" FOREIGN KEY ("tenant_id", "credit_note_id")
        REFERENCES "sales_credit_notes"("tenant_id", "id")
);
CREATE UNIQUE INDEX "sales_invoice_corrections_new_key" ON "sales_invoice_corrections"("tenant_id", "new_invoice_id");

CREATE TABLE "sales_invoice_correction_money" (
    "tenant_id" UUID NOT NULL,
    "old_invoice_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    -- The order the money was set against the old invoice, kept when it goes on the new one.
    "position" INTEGER NOT NULL,
    CONSTRAINT "sales_invoice_correction_money_pkey" PRIMARY KEY ("tenant_id", "old_invoice_id", "receipt_id"),
    CONSTRAINT "sales_invoice_correction_money_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "sales_invoice_correction_money_link_fkey" FOREIGN KEY ("tenant_id", "old_invoice_id")
        REFERENCES "sales_invoice_corrections"("tenant_id", "old_invoice_id"),
    CONSTRAINT "sales_invoice_correction_money_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id")
        REFERENCES "sales_receipts"("tenant_id", "id")
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_invoice_corrections', 'sales_invoice_correction_money']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    -- A record of what happened: written once.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- The second and last way allocations are deleted: an invoice that was credited in full and has a
-- replacement draft gives its money back, to be set against the replacement when that is posted.
CREATE FUNCTION release_replaced_allocations(p_invoice uuid) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH gone AS (
    DELETE FROM sales_receipt_allocations a
     WHERE a.tenant_id = current_tenant_id() AND a.invoice_id = p_invoice
       AND EXISTS (SELECT 1 FROM sales_invoice_corrections c
                     JOIN sales_invoices d ON d.tenant_id = c.tenant_id AND d.id = c.new_invoice_id
                    WHERE c.tenant_id = current_tenant_id() AND c.old_invoice_id = p_invoice
                      AND d.status = 'draft')
       AND (SELECT i.total FROM sales_invoices i WHERE i.id = p_invoice)
           <= (SELECT coalesce(sum(n.total), 0) FROM sales_credit_notes n
                WHERE n.invoice_id = p_invoice AND n.status = 'posted')
       -- A reversed receipt keeps its record.
       AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v WHERE v.receipt_id = a.receipt_id)
    RETURNING 1)
  SELECT count(*)::int FROM gone
$$;
REVOKE ALL ON FUNCTION release_replaced_allocations(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION release_replaced_allocations(uuid) TO app_user;
  END IF;
END
$$;
