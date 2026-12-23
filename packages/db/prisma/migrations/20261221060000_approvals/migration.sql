-- C7: approvals configured by each company (docs/REQUIREMENTS.md FR-CORE-10).

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('pending', 'approved', 'rejected', 'cancelled');

-- CreateTable
CREATE TABLE "approval_policies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "doc_type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "approval_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_levels" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "level" INTEGER NOT NULL,
    "approver_type" TEXT NOT NULL,
    "approver_id" UUID NOT NULL,
    "min_approvals" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "approval_levels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "doc_type" TEXT NOT NULL,
    "doc_id" TEXT NOT NULL,
    "policy_id" UUID NOT NULL,
    "levels" JSONB NOT NULL,
    "facts" JSONB NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'pending',
    "current_level" INTEGER NOT NULL DEFAULT 1,
    "requested_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_actions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "level" INTEGER NOT NULL,
    "actor_id" UUID NOT NULL,
    "on_behalf_of" UUID,
    "decision" TEXT NOT NULL,
    "comment" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_delegations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "from_user" UUID NOT NULL,
    "to_user" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_delegations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approval_policies_tenant_id_doc_type_priority_idx" ON "approval_policies"("tenant_id", "doc_type", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "approval_policies_tenant_id_id_key" ON "approval_policies"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "approval_levels_tenant_id_idx" ON "approval_levels"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_levels_policy_id_level_key" ON "approval_levels"("policy_id", "level");

-- CreateIndex
CREATE INDEX "approval_requests_tenant_id_status_idx" ON "approval_requests"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "approval_requests_tenant_id_doc_type_doc_id_idx" ON "approval_requests"("tenant_id", "doc_type", "doc_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_requests_tenant_id_id_key" ON "approval_requests"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "approval_actions_tenant_id_idx" ON "approval_actions"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_actions_request_id_actor_id_key" ON "approval_actions"("request_id", "actor_id");

-- CreateIndex
CREATE INDEX "approval_delegations_tenant_id_to_user_idx" ON "approval_delegations"("tenant_id", "to_user");

-- AddForeignKey
ALTER TABLE "approval_levels" ADD CONSTRAINT "approval_levels_tenant_id_policy_id_fkey" FOREIGN KEY ("tenant_id", "policy_id") REFERENCES "approval_policies"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_actions" ADD CONSTRAINT "approval_actions_tenant_id_request_id_fkey" FOREIGN KEY ("tenant_id", "request_id") REFERENCES "approval_requests"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One open request per document.
CREATE UNIQUE INDEX approval_requests_one_pending ON "approval_requests" ("tenant_id", "doc_type", "doc_id")
  WHERE "status" = 'pending';
ALTER TABLE "approval_levels" ADD CONSTRAINT approval_levels_type CHECK ("approver_type" IN ('role', 'user'));
ALTER TABLE "approval_levels" ADD CONSTRAINT approval_levels_min CHECK ("min_approvals" BETWEEN 1 AND 20 AND "level" BETWEEN 1 AND 10);
ALTER TABLE "approval_actions" ADD CONSTRAINT approval_actions_decision CHECK ("decision" IN ('approve', 'reject'));
ALTER TABLE "approval_delegations" ADD CONSTRAINT approval_delegations_period CHECK ("ends_at" > "starts_at" AND "from_user" <> "to_user");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_policies', 'approval_levels', 'approval_requests', 'approval_actions', 'approval_delegations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "approval_policies" TO app_user;
    GRANT SELECT, INSERT, DELETE ON "approval_levels" TO app_user;
    GRANT SELECT, INSERT, UPDATE ON "approval_requests" TO app_user;
    -- Decisions are append-only.
    GRANT SELECT, INSERT ON "approval_actions" TO app_user;
    GRANT SELECT, INSERT, UPDATE ON "approval_delegations" TO app_user;
  END IF;
END
$$;
