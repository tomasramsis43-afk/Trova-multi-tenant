-- Money taken ahead of an inpatient's bill: an unallocated receipt, tied to the stay.
CREATE TABLE "clinic_deposits" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_deposits_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_deposits_receipt_key" ON "clinic_deposits"("tenant_id", "receipt_id");
CREATE INDEX "clinic_deposits_admission_idx" ON "clinic_deposits"("tenant_id", "admission_id");
ALTER TABLE "clinic_deposits" ADD CONSTRAINT "clinic_deposits_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_deposits" ADD CONSTRAINT "clinic_deposits_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "sales_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_deposits'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
