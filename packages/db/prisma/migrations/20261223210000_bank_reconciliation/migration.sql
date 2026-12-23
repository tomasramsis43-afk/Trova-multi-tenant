-- Bank reconciliation: imported statement lines and which journal lines they stand for.
-- Nothing here ever changes the books.
CREATE UNIQUE INDEX "journal_lines_tenant_id_id_key" ON "journal_lines"("tenant_id", "id");

-- One row per imported file that brought something new.
CREATE TABLE "bank_statements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "date_from" DATE NOT NULL,
    "date_to" DATE NOT NULL,
    "closing_balance" DECIMAL(20,6) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bank_statements_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "bank_statements_tenant_id_id_key" ON "bank_statements"("tenant_id", "id");
CREATE INDEX "bank_statements_tenant_id_account_id_date_to_idx" ON "bank_statements"("tenant_id", "account_id", "date_to");
ALTER TABLE "bank_statements"
    ADD CONSTRAINT "bank_statements_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- amount: positive is money into the account (a debit in the books).
CREATE TABLE "bank_statement_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "ignored_reason" TEXT,
    "ignored_by" UUID,
    CONSTRAINT "bank_statement_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bank_statement_lines_amount" CHECK ("amount" <> 0),
    CONSTRAINT "bank_statement_lines_ignored" CHECK (num_nonnulls("ignored_reason", "ignored_by") IN (0, 2))
);
CREATE UNIQUE INDEX "bank_statement_lines_tenant_id_id_key" ON "bank_statement_lines"("tenant_id", "id");
-- The same line of the same account is stored once, however often its file is imported.
CREATE UNIQUE INDEX "bank_statement_lines_once" ON "bank_statement_lines"("tenant_id", "account_id", "fingerprint");
CREATE INDEX "bank_statement_lines_statement_idx" ON "bank_statement_lines"("tenant_id", "statement_id");
ALTER TABLE "bank_statement_lines"
    ADD CONSTRAINT "bank_statement_lines_statement_fkey" FOREIGN KEY ("tenant_id", "statement_id") REFERENCES "bank_statements"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
    ADD CONSTRAINT "bank_statement_lines_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- A journal line stands for one statement line at most; a statement line may need several.
CREATE TABLE "bank_matches" (
    "tenant_id" UUID NOT NULL,
    "statement_line_id" UUID NOT NULL,
    "journal_line_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bank_matches_pkey" PRIMARY KEY ("statement_line_id", "journal_line_id")
);
CREATE UNIQUE INDEX "bank_matches_tenant_id_journal_line_id_key" ON "bank_matches"("tenant_id", "journal_line_id");
ALTER TABLE "bank_matches"
    ADD CONSTRAINT "bank_matches_statement_line_fkey" FOREIGN KEY ("tenant_id", "statement_line_id") REFERENCES "bank_statement_lines"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
    ADD CONSTRAINT "bank_matches_journal_line_fkey" FOREIGN KEY ("tenant_id", "journal_line_id") REFERENCES "journal_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "bank_statements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_statements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bank_statements" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "bank_statement_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_statement_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bank_statement_lines" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "bank_matches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bank_matches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bank_matches" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "bank_statements", "bank_statement_lines" TO app_user;
    GRANT SELECT, INSERT, DELETE ON "bank_matches" TO app_user;
  END IF;
END
$$;
