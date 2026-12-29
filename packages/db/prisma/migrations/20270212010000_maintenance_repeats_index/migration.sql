-- The repeated breakdowns report looks up the last repair of each equipment before a fault.
CREATE INDEX "maint_orders_equipment_finished_idx"
    ON "maint_orders" ("tenant_id", "equipment_id", "finished_on");
