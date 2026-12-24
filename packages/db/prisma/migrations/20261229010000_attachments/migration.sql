-- Files attached to documents. The bytes live apart from the description, behind the API's
-- storage interface, so they can move elsewhere without touching the rest.
CREATE TABLE "attachments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "parent_type" TEXT NOT NULL,
    "parent_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "attachments_parent" CHECK ("parent_type" IN
      ('purchase_invoice', 'expense', 'journal', 'employee', 'maintenance_order')),
    CONSTRAINT "attachments_type" CHECK ("content_type" IN
      ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')),
    CONSTRAINT "attachments_size" CHECK ("size" > 0 AND "size" <= 2097152)
);
CREATE UNIQUE INDEX "attachments_tenant_id_id_key" ON "attachments"("tenant_id", "id");
CREATE INDEX "attachments_tenant_id_parent_idx" ON "attachments"("tenant_id", "parent_type", "parent_id");

CREATE TABLE "attachment_blobs" (
    "tenant_id" UUID NOT NULL,
    "attachment_id" UUID NOT NULL,
    "bytes" BYTEA NOT NULL,
    CONSTRAINT "attachment_blobs_pkey" PRIMARY KEY ("tenant_id", "attachment_id")
);
ALTER TABLE "attachment_blobs"
    ADD CONSTRAINT "attachment_blobs_fkey" FOREIGN KEY ("tenant_id", "attachment_id") REFERENCES "attachments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "attachments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "attachments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "attachments" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "attachment_blobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "attachment_blobs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "attachment_blobs" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- A deleted draft takes its files with it, so they stop counting against the company's limit.
CREATE FUNCTION drop_attachments() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM attachments
   WHERE tenant_id = OLD.tenant_id AND parent_id = OLD.id AND parent_type = ANY (TG_ARGV);
  RETURN OLD;
END $$;
CREATE TRIGGER drop_attachments AFTER DELETE ON "purchase_invoices"
  FOR EACH ROW EXECUTE FUNCTION drop_attachments('purchase_invoice');
CREATE TRIGGER drop_attachments AFTER DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION drop_attachments('journal', 'expense');
CREATE TRIGGER drop_attachments AFTER DELETE ON "employees"
  FOR EACH ROW EXECUTE FUNCTION drop_attachments('employee');
CREATE TRIGGER drop_attachments AFTER DELETE ON "maint_orders"
  FOR EACH ROW EXECUTE FUNCTION drop_attachments('maintenance_order');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, DELETE ON "attachments", "attachment_blobs" TO app_user;
  END IF;
END
$$;
