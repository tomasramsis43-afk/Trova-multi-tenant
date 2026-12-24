import { z } from 'zod';
import { PackBody } from '../inventory/pack.js';

const qty = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const price = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);

const common = {
  itemId: z.string().uuid(),
  description: z.string().trim().min(1).max(500).optional(),
  discount: price.optional(),
  taxCodeId: z.string().uuid(),
  lotCode: z.string().trim().min(1).max(80).optional(),
  /** The price and discount have the tax inside. */
  priceIncludesTax: z.literal(true).optional(),
};

/** A line of an invoice, quote or order: qty and price in the base unit, or a pack, never both. */
export const SalesLineBody = z.union([
  z.strictObject({ ...common, qty, unitPrice: price }),
  z.strictObject({ ...common, pack: PackBody }),
]);
