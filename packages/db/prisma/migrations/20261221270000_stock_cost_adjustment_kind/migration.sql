-- A receipt that covers negative stock corrects the cost the sales were booked at.
-- Alone in its migration: Postgres cannot use a new enum value in the transaction that adds it.
ALTER TYPE "StockMoveKind" ADD VALUE 'cost_adjustment';
