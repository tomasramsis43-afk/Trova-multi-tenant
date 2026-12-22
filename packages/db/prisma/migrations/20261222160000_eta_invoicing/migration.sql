-- E2: Egyptian e-invoicing (ETA), on the integration engine of 20261222140000_e_invoicing.

ALTER TABLE "integrations" DROP CONSTRAINT "integrations_provider_check";
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_provider_check"
  CHECK ("provider" IN ('zatca','eta'));

-- The authority's own codes for what the company sells, taxes and sells from.
ALTER TABLE "items"
  ADD COLUMN "eta_code_type" TEXT,
  ADD COLUMN "eta_code" TEXT,
  ADD COLUMN "eta_unit" TEXT,
  ADD CONSTRAINT items_eta CHECK (
    num_nonnulls("eta_code_type","eta_code","eta_unit") IN (0, 3)
    AND "eta_code_type" IN ('GS1','EGS'));
-- NULL: worked out from the category and rate where that is possible.
ALTER TABLE "tax_codes" ADD COLUMN "eta_subtype" TEXT;
-- NULL: the head office, branch 0.
ALTER TABLE "branches" ADD COLUMN "eta_code" TEXT;

-- A company's registration with the ETA system. One per company; connecting again replaces it.
CREATE TABLE "eta_connections" (
  "tenant_id" UUID PRIMARY KEY REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "environment" TEXT NOT NULL CHECK ("environment" IN ('preprod')),
  "registration_number" TEXT NOT NULL,
  "activity_code" TEXT NOT NULL,
  -- AES-256-GCM (FIELD_ENCRYPTION_KEY).
  "client_id_enc" TEXT NOT NULL,
  "client_secret_enc" TEXT NOT NULL,
  "connected_by" UUID NOT NULL,
  "connected_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);

-- pending:   posted, not built yet        blocked: data missing, a person must act
-- built:     waiting to be sent           failed:  gave up sending, can be retried
-- submitted: received, being checked      valid / invalid: ETA's verdict. An invalid
--            document is issued again as a new row.
CREATE TABLE "eta_documents" (
  "id" UUID PRIMARY KEY,
  "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "invoice_id" UUID,
  "credit_note_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'pending'
    CHECK ("status" IN ('pending','blocked','built','failed','submitted','valid','invalid')),
  "environment" TEXT,
  -- The document exactly as sent (JSON text).
  "body" TEXT,
  "built_at" TIMESTAMPTZ(6),
  -- Set before the first try. From then on ETA is asked for the document before it is sent again.
  "tried_at" TIMESTAMPTZ(6),
  -- ETA's own identification of the document.
  "uuid" TEXT,
  "long_id" TEXT,
  "submission_id" TEXT,
  "problems" JSONB NOT NULL DEFAULT '[]',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "answered_at" TIMESTAMPTZ(6),
  UNIQUE ("tenant_id", "id"),
  CONSTRAINT eta_documents_source CHECK (num_nonnulls("invoice_id","credit_note_id") = 1),
  CONSTRAINT eta_documents_built CHECK (
    num_nonnulls("environment","body","built_at")
      = CASE WHEN "status" IN ('pending','blocked') THEN 0 ELSE 3 END),
  CONSTRAINT eta_documents_received CHECK (
    "status" NOT IN ('submitted','valid') OR num_nonnulls("uuid","submission_id") = 2),
  FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "sales_invoices"("tenant_id","id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenant_id","credit_note_id") REFERENCES "sales_credit_notes"("tenant_id","id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "eta_documents_live_invoice" ON "eta_documents"("invoice_id") WHERE "status" <> 'invalid';
CREATE UNIQUE INDEX "eta_documents_live_note" ON "eta_documents"("credit_note_id") WHERE "status" <> 'invalid';
CREATE INDEX "eta_documents_recent" ON "eta_documents"("tenant_id","created_at" DESC);

-- What was sent is evidence: it never changes, and neither does ETA's verdict.
CREATE FUNCTION eta_documents_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD."status" IN ('valid','invalid') THEN
    RAISE EXCEPTION 'An answered e-invoice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."tenant_id", NEW."invoice_id", NEW."credit_note_id")
     IS DISTINCT FROM (OLD."tenant_id", OLD."invoice_id", OLD."credit_note_id")
     OR (OLD."body" IS NOT NULL AND
         (NEW."body", NEW."environment", NEW."built_at")
         IS DISTINCT FROM (OLD."body", OLD."environment", OLD."built_at"))
     OR (OLD."uuid" IS NOT NULL AND
         (NEW."uuid", NEW."submission_id") IS DISTINCT FROM (OLD."uuid", OLD."submission_id")) THEN
    RAISE EXCEPTION 'A built e-invoice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER eta_documents_guard BEFORE UPDATE ON "eta_documents"
  FOR EACH ROW EXECUTE FUNCTION eta_documents_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['eta_connections','eta_documents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE ALL ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
