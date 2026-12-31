-- What a company offer took off a shop line, in the price's own terms: the buyer's page
-- tells it apart from the coupon.
ALTER TABLE shop_order_lines
  ADD COLUMN offer_discount DECIMAL(20,6) NOT NULL DEFAULT 0 CHECK (offer_discount >= 0);
