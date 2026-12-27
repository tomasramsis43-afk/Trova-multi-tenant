-- Distribution companies, first part: reps (each with a van warehouse), routes and visits.
CREATE TABLE "dist_reps" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "user_id" UUID,
    "salesperson_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "van_warehouse_id" UUID NOT NULL,
    "phone" TEXT,
    "vehicle_plate" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "dist_reps_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "dist_reps_tenant_id_id_key" ON "dist_reps"("tenant_id", "id");
CREATE UNIQUE INDEX "dist_reps_tenant_id_name_key" ON "dist_reps"("tenant_id", "name");
CREATE UNIQUE INDEX "dist_reps_tenant_id_user_id_key" ON "dist_reps"("tenant_id", "user_id");
CREATE UNIQUE INDEX "dist_reps_tenant_id_salesperson_id_key" ON "dist_reps"("tenant_id", "salesperson_id");
CREATE UNIQUE INDEX "dist_reps_tenant_id_van_warehouse_id_key" ON "dist_reps"("tenant_id", "van_warehouse_id");

CREATE TABLE "dist_routes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "rep_id" UUID NOT NULL,
    "weekdays" INTEGER[] NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "dist_routes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT dist_routes_valid CHECK (cardinality("weekdays") BETWEEN 1 AND 7 AND "weekdays" <@ ARRAY[0,1,2,3,4,5,6])
);
CREATE UNIQUE INDEX "dist_routes_tenant_id_id_key" ON "dist_routes"("tenant_id", "id");
CREATE UNIQUE INDEX "dist_routes_tenant_id_name_key" ON "dist_routes"("tenant_id", "name");
CREATE INDEX "dist_routes_tenant_id_rep_id_idx" ON "dist_routes"("tenant_id", "rep_id");

CREATE TABLE "dist_route_stops" (
    "tenant_id" UUID NOT NULL,
    "route_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    CONSTRAINT "dist_route_stops_pkey" PRIMARY KEY ("tenant_id", "route_id", "customer_id"),
    CONSTRAINT dist_route_stops_valid CHECK ("seq" > 0)
);
CREATE INDEX "dist_route_stops_tenant_id_customer_id_idx" ON "dist_route_stops"("tenant_id", "customer_id");

CREATE TABLE "dist_visits" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rep_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "outcome" TEXT NOT NULL,
    "note" TEXT,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "visited_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    CONSTRAINT "dist_visits_pkey" PRIMARY KEY ("id"),
    CONSTRAINT dist_visits_valid CHECK ("outcome" IN ('sold', 'visited', 'no_sale', 'closed')
      AND ("latitude" IS NULL) = ("longitude" IS NULL)
      AND ("latitude" IS NULL OR ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180)))
);
CREATE UNIQUE INDEX "dist_visits_tenant_id_id_key" ON "dist_visits"("tenant_id", "id");
CREATE UNIQUE INDEX "dist_visits_tenant_id_rep_id_customer_id_date_key" ON "dist_visits"("tenant_id", "rep_id", "customer_id", "date");
CREATE INDEX "dist_visits_tenant_id_date_idx" ON "dist_visits"("tenant_id", "date");

ALTER TABLE "dist_reps" ADD CONSTRAINT "dist_reps_salesperson_fkey" FOREIGN KEY ("tenant_id", "salesperson_id") REFERENCES "salespeople"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "dist_reps" ADD CONSTRAINT "dist_reps_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "dist_reps" ADD CONSTRAINT "dist_reps_van_fkey" FOREIGN KEY ("tenant_id", "van_warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "dist_routes" ADD CONSTRAINT "dist_routes_rep_fkey" FOREIGN KEY ("tenant_id", "rep_id") REFERENCES "dist_reps"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "dist_route_stops" ADD CONSTRAINT "dist_route_stops_route_fkey" FOREIGN KEY ("tenant_id", "route_id") REFERENCES "dist_routes"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "dist_route_stops" ADD CONSTRAINT "dist_route_stops_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "dist_visits" ADD CONSTRAINT "dist_visits_rep_fkey" FOREIGN KEY ("tenant_id", "rep_id") REFERENCES "dist_reps"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "dist_visits" ADD CONSTRAINT "dist_visits_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dist_reps', 'dist_routes', 'dist_route_stops', 'dist_visits'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
