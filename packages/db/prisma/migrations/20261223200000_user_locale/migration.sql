-- The language the user chose for the web app. NULL: never chosen, the device decides.
-- Written by the user alone, under the users_update_self policy.
ALTER TABLE "users" ADD COLUMN "locale" TEXT;
ALTER TABLE "users" ADD CONSTRAINT "users_locale_check" CHECK ("locale" IN ('ar', 'en'));
