-- Restaurants: serving order. A section has a course (starter, main, dessert); a later course waits
-- in the kitchen until the waiter calls for it.
ALTER TABLE "restaurant_menu_sections"
  ADD COLUMN "course" INTEGER,
  ADD CONSTRAINT "restaurant_menu_sections_course_check" CHECK ("course" BETWEEN 1 AND 3);
ALTER TABLE "restaurant_order_lines"
  ADD COLUMN "course" INTEGER,
  ADD COLUMN "held" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "restaurant_order_lines_course_check" CHECK ("course" BETWEEN 1 AND 3);
