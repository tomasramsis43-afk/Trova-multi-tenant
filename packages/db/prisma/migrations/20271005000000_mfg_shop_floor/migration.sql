-- The worker's screen: a timer on each operation step of a production order.
ALTER TABLE "mfg_order_steps"
  ADD COLUMN "running_since" TIMESTAMPTZ(6),
  ADD COLUMN "spent_minutes" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "done_at" TIMESTAMPTZ(6),
  ADD COLUMN "worker_id" UUID;
