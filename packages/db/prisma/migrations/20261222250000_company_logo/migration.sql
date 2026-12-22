-- The company's logo for printed documents, small enough to live in the row (a data URL).
ALTER TABLE "tenants" ADD COLUMN "logo" TEXT;
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_logo_check"
  CHECK ("logo" IS NULL OR (length("logo") <= 90000 AND "logo" ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/]+=*$'));
