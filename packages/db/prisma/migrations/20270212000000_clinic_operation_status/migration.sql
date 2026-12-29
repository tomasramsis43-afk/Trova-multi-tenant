-- An operation that has started and not ended. Alone: a new value cannot be used in the
-- transaction that adds it.
ALTER TYPE "ClinicOperationStatus" ADD VALUE 'in_progress' AFTER 'scheduled';
