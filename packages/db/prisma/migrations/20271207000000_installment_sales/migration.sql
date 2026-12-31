-- A shop's sale paid by instalments: the invoice is for the whole price, and the plan says when
-- each part is due. The instalments themselves live in "installments" (source 'invoice').
CREATE TABLE "sales_installment_plans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "price" DECIMAL(20,6) NOT NULL,
    "down_payment" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "guarantor_name" TEXT,
    "guarantor_phone" TEXT,
    "guarantor_id_no" TEXT,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_installment_plans_values_check" CHECK ("price" > 0 AND "down_payment" >= 0 AND "down_payment" < "price"),
    CONSTRAINT "sales_installment_plans_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sales_installment_plans_tenant_id_id_key" ON "sales_installment_plans"("tenant_id", "id");
CREATE UNIQUE INDEX "sales_installment_plans_tenant_id_invoice_id_key" ON "sales_installment_plans"("tenant_id", "invoice_id");
CREATE INDEX "sales_installment_plans_tenant_id_branch_id_created_at_idx" ON "sales_installment_plans"("tenant_id", "branch_id", "created_at");
ALTER TABLE "sales_installment_plans" ADD CONSTRAINT "sales_installment_plans_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_installment_plans" ADD CONSTRAINT "sales_installment_plans_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_installment_plans" ADD CONSTRAINT "sales_installment_plans_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "sales_installment_plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sales_installment_plans" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sales_installment_plans" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sales_installment_plans" TO app_user;
  END IF;
END
$$;
