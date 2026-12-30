-- Why a visit ended without a sale, picked from a list.
ALTER TABLE "dist_visits" ADD COLUMN "reason" TEXT;
ALTER TABLE "dist_visits" ADD CONSTRAINT "dist_visits_reason_check" CHECK ("reason" IS NULL OR ("outcome" = 'no_sale' AND "reason" IN ('has_stock', 'price', 'no_cash', 'owner_absent', 'competitor', 'credit_hold', 'no_demand', 'other')));
