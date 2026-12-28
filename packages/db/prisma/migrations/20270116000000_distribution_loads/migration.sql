-- Distribution, second part: a rep asks for goods, and loading the van moves them.
CREATE TABLE "dist_loads" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rep_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "note" TEXT,
    "transfer_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(6),
    CONSTRAINT "dist_loads_pkey" PRIMARY KEY ("id"),
    CONSTRAINT dist_loads_valid CHECK ("status" IN ('requested', 'loaded', 'rejected'))
);
CREATE UNIQUE INDEX "dist_loads_tenant_id_id_key" ON "dist_loads"("tenant_id", "id");
CREATE INDEX "dist_loads_tenant_id_rep_id_idx" ON "dist_loads"("tenant_id", "rep_id");

CREATE TABLE "dist_load_lines" (
    "tenant_id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    "qty_loaded" DECIMAL(20,4),
    CONSTRAINT "dist_load_lines_pkey" PRIMARY KEY ("tenant_id", "load_id", "line_no"),
    CONSTRAINT dist_load_lines_valid CHECK ("qty" > 0 AND ("qty_loaded" IS NULL OR "qty_loaded" >= 0))
);

ALTER TABLE "dist_loads" ADD CONSTRAINT "dist_loads_rep_fkey" FOREIGN KEY ("tenant_id", "rep_id") REFERENCES "dist_reps"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "dist_load_lines" ADD CONSTRAINT "dist_load_lines_load_fkey" FOREIGN KEY ("tenant_id", "load_id") REFERENCES "dist_loads"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "dist_load_lines" ADD CONSTRAINT "dist_load_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dist_loads', 'dist_load_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
