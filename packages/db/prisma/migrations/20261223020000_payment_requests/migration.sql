-- A supplier payment waiting for approval: nothing is booked until it is approved.
CREATE TABLE "supplier_payment_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "payment_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "supplier_payment_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT supplier_payment_requests_status CHECK ("status" IN ('pending', 'posted', 'rejected', 'cancelled'))
);
CREATE UNIQUE INDEX "supplier_payment_requests_tenant_id_id_key" ON "supplier_payment_requests"("tenant_id", "id");
CREATE UNIQUE INDEX "supplier_payment_requests_tenant_id_request_id_key" ON "supplier_payment_requests"("tenant_id", "request_id");
CREATE INDEX "supplier_payment_requests_tenant_id_status_idx" ON "supplier_payment_requests"("tenant_id", "status");

ALTER TABLE "supplier_payment_requests" ADD CONSTRAINT "supplier_payment_requests_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "supplier_payment_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "supplier_payment_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "supplier_payment_requests" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "supplier_payment_requests" TO app_user;
  END IF;
END
$$;
