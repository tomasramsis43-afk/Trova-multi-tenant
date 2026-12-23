-- E1: outside integrations (switch per company, log of every call) and Saudi e-invoicing (ZATCA).

-- What a tax invoice must say about the seller, the buyer and an untaxed line.
ALTER TABLE "tenants"
  ADD COLUMN "street" TEXT,
  ADD COLUMN "building_no" TEXT,
  ADD COLUMN "district" TEXT,
  ADD COLUMN "city" TEXT,
  ADD COLUMN "postal_code" TEXT;

-- country_code NULL: the same country as the company.
ALTER TABLE "customers"
  ADD COLUMN "street" TEXT,
  ADD COLUMN "building_no" TEXT,
  ADD COLUMN "district" TEXT,
  ADD COLUMN "city" TEXT,
  ADD COLUMN "postal_code" TEXT,
  ADD COLUMN "country_code" CHAR(2),
  ADD COLUMN "id_scheme" TEXT,
  ADD COLUMN "id_number" TEXT,
  ADD CONSTRAINT customers_other_id CHECK (("id_scheme" IS NULL) = ("id_number" IS NULL));

ALTER TABLE "tax_codes"
  ADD COLUMN "exemption_code" TEXT,
  ADD CONSTRAINT tax_codes_exemption CHECK ("exemption_code" IS NULL OR "category" <> 'S');

-- One row per company and provider that was ever switched on.
CREATE TABLE "integrations" (
  "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "provider" TEXT NOT NULL CHECK ("provider" IN ('zatca')),
  "enabled" BOOLEAN NOT NULL,
  "changed_by" UUID NOT NULL,
  "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenant_id", "provider")
);

-- One line per call to an outside service. Never holds what was sent, keys or passwords.
CREATE TABLE "integration_calls" (
  "id" UUID PRIMARY KEY,
  "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "provider" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "reference" TEXT,
  "http_status" INTEGER,
  "outcome" TEXT NOT NULL CHECK ("outcome" IN ('ok','refused','unavailable')),
  "duration_ms" INTEGER NOT NULL,
  "at" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX "integration_calls_recent" ON "integration_calls"("tenant_id","at" DESC);

-- A solution unit (EGS) registered with ZATCA. Each has its own counter and hash chain.
CREATE TABLE "zatca_units" (
  "id" UUID PRIMARY KEY,
  "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "environment" TEXT NOT NULL CHECK ("environment" IN ('sandbox','simulation','production')),
  "vat_number" TEXT NOT NULL,
  "serial" TEXT NOT NULL,
  "certificate" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  -- AES-256-GCM (FIELD_ENCRYPTION_KEY): the signing key and the API credentials.
  "private_key_enc" TEXT NOT NULL,
  "token_enc" TEXT NOT NULL,
  "secret_enc" TEXT NOT NULL,
  "last_counter" INTEGER NOT NULL DEFAULT 0,
  "last_hash" TEXT NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  UNIQUE ("tenant_id", "id")
);
CREATE UNIQUE INDEX "zatca_units_one_active" ON "zatca_units"("tenant_id") WHERE "is_active";

-- pending:  posted, not built yet          blocked:  data missing, a person must act
-- signed:   built and waiting to be sent   failed:   gave up sending, can be retried
-- cleared / reported: accepted by ZATCA    rejected: refused; issued again as a new row
CREATE TABLE "einvoice_documents" (
  "id" UUID PRIMARY KEY,
  "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "invoice_id" UUID,
  "credit_note_id" UUID,
  "status" TEXT NOT NULL DEFAULT 'pending'
    CHECK ("status" IN ('pending','blocked','signed','failed','cleared','reported','rejected')),
  "simplified" BOOLEAN,
  "unit_id" UUID,
  "uuid" UUID,
  "counter" INTEGER,
  "previous_hash" TEXT,
  "hash" TEXT,
  "xml" TEXT,
  "cleared_xml" TEXT,
  "qr" TEXT,
  -- Codes and texts of what is wrong or was warned about: [{ code, message }].
  "problems" JSONB NOT NULL DEFAULT '[]',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "signed_at" TIMESTAMPTZ(6),
  "answered_at" TIMESTAMPTZ(6),
  UNIQUE ("tenant_id", "id"),
  CONSTRAINT einvoice_documents_source CHECK (num_nonnulls("invoice_id","credit_note_id") = 1),
  CONSTRAINT einvoice_documents_built CHECK (
    num_nonnulls("simplified","unit_id","uuid","counter","previous_hash","hash","xml","qr","signed_at")
      = CASE WHEN "status" IN ('pending','blocked') THEN 0 ELSE 9 END),
  FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "sales_invoices"("tenant_id","id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenant_id","credit_note_id") REFERENCES "sales_credit_notes"("tenant_id","id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenant_id","unit_id") REFERENCES "zatca_units"("tenant_id","id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "einvoice_documents_live_invoice" ON "einvoice_documents"("invoice_id") WHERE "status" <> 'rejected';
CREATE UNIQUE INDEX "einvoice_documents_live_note" ON "einvoice_documents"("credit_note_id") WHERE "status" <> 'rejected';
CREATE UNIQUE INDEX "einvoice_documents_counter" ON "einvoice_documents"("unit_id","counter");
CREATE INDEX "einvoice_documents_recent" ON "einvoice_documents"("tenant_id","created_at" DESC);

-- What was signed is evidence: it never changes, and neither does ZATCA's answer.
CREATE FUNCTION einvoice_documents_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD."status" IN ('cleared','reported','rejected') THEN
    RAISE EXCEPTION 'An answered e-invoice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."xml" IS NOT NULL AND (
       (NEW."unit_id", NEW."uuid", NEW."counter", NEW."previous_hash", NEW."hash", NEW."xml",
        NEW."simplified", NEW."signed_at")
       IS DISTINCT FROM
       (OLD."unit_id", OLD."uuid", OLD."counter", OLD."previous_hash", OLD."hash", OLD."xml",
        OLD."simplified", OLD."signed_at")) THEN
    RAISE EXCEPTION 'A signed e-invoice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER einvoice_documents_guard BEFORE UPDATE ON "einvoice_documents"
  FOR EACH ROW EXECUTE FUNCTION einvoice_documents_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['integrations','integration_calls','zatca_units','einvoice_documents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE ALL ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT UPDATE ON "integrations", "einvoice_documents" TO app_user;
    GRANT UPDATE ("last_counter","last_hash","is_active") ON "zatca_units" TO app_user;
  END IF;
END
$$;

-- The auditor role of companies made before today: see 20261222110000_purchase_orders.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'e_invoicing.documents.view'
  FROM "roles" r
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
