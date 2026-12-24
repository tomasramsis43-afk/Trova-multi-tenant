-- When a dish was taken back, so the kitchen screen can show it struck through for a while.
ALTER TABLE restaurant_order_lines ADD COLUMN cancelled_at timestamptz(6);
