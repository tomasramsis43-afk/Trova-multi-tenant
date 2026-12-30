-- Rent returned to a tenant who left early is a collection of a negative amount: the owner's
-- money and the management fee on it both come down by it.
ALTER TABLE "re_collections" DROP CONSTRAINT "re_collections_amount_check";
ALTER TABLE "re_collections" ADD CONSTRAINT "re_collections_amount_check" CHECK ("amount" <> 0);
