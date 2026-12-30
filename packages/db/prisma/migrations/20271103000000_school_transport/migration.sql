-- School transport: a bus route is a group of kind 'bus', so its seats, subscriptions, instalments
-- and collection work as a class's do.
ALTER TABLE "sc_groups"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'class',
  ADD COLUMN "plate" TEXT,
  ADD COLUMN "driver_phone" TEXT;
ALTER TABLE "sc_groups" ADD CONSTRAINT "sc_groups_kind_check" CHECK ("kind" IN ('class', 'bus'));
