-- D5 (FR-PUR-01): purchase requests and supplier quotes.
-- request (what is needed, no prices) -> approval -> quotes from suppliers -> purchase order.
CREATE TYPE "PurchaseRequestStatus" AS ENUM ('draft', 'submitted', 'approved', 'ordered', 'rejected', 'cancelled');

CREATE TABLE "purchase_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    "needed_date" DATE,
    "memo" TEXT,
    "status" "PurchaseRequestStatus" NOT NULL DEFAULT 'draft',
    "order_id" UUID,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "reject_reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "purchase_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT purchase_requests_number CHECK ("status" IN ('draft', 'cancelled') OR "number" IS NOT NULL),
    CONSTRAINT purchase_requests_order CHECK ("status" <> 'ordered' OR "order_id" IS NOT NULL)
);
CREATE UNIQUE INDEX "purchase_requests_tenant_id_id_key" ON "purchase_requests"("tenant_id", "id");
CREATE UNIQUE INDEX "purchase_requests_tenant_id_number_key" ON "purchase_requests"("tenant_id", "number");
CREATE INDEX "purchase_requests_tenant_id_date_idx" ON "purchase_requests"("tenant_id", "date");

CREATE TABLE "purchase_request_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "description" TEXT,
    "qty" DECIMAL(20,4) NOT NULL,
    CONSTRAINT "purchase_request_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT purchase_request_lines_qty CHECK ("qty" > 0)
);
CREATE UNIQUE INDEX "purchase_request_lines_tenant_id_id_key" ON "purchase_request_lines"("tenant_id", "id");
CREATE UNIQUE INDEX "purchase_request_lines_request_id_line_no_key" ON "purchase_request_lines"("request_id", "line_no");

CREATE TABLE "supplier_quotes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "valid_until" DATE,
    "memo" TEXT,
    -- [{requestLineId, unitPrice, taxCodeId}], one for every line of the request.
    "prices" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "supplier_quotes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "supplier_quotes_tenant_id_id_key" ON "supplier_quotes"("tenant_id", "id");
CREATE UNIQUE INDEX "supplier_quotes_request_id_supplier_id_key" ON "supplier_quotes"("request_id", "supplier_id");

ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "purchase_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_request_lines" ADD CONSTRAINT "purchase_request_lines_request_fkey" FOREIGN KEY ("tenant_id", "request_id") REFERENCES "purchase_requests"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "purchase_request_lines" ADD CONSTRAINT "purchase_request_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "supplier_quotes" ADD CONSTRAINT "supplier_quotes_request_fkey" FOREIGN KEY ("tenant_id", "request_id") REFERENCES "purchase_requests"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "supplier_quotes" ADD CONSTRAINT "supplier_quotes_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_requests', 'purchase_request_lines', 'supplier_quotes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- Companies made before today stored the auditor's list without the new key.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'purchases.requests.view'
  FROM "roles" r
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
