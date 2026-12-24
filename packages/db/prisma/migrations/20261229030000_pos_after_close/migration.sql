-- A sale received after its shift was closed is not in the expected cash of that close. It is
-- added when it posts.
ALTER TABLE "pos_sales" ADD COLUMN "after_close" BOOLEAN NOT NULL DEFAULT false;
