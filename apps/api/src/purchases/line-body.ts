import { z } from 'zod';
import { DateOnly } from '../accounting/dates.js';
import { PackBody } from '../inventory/pack.js';

const qty = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const price = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);

const common = {
  itemId: z.string().uuid(),
  description: z.string().trim().min(1).max(500).optional(),
  discount: price.optional(),
  taxCodeId: z.string().uuid(),
};

const invoiceOnly = {
  lotCode: z.string().trim().min(1).max(80).optional(),
  expiryDate: DateOnly.optional(),
  receiptLineId: z.string().uuid().optional(),
  orderLineId: z.string().uuid().optional(),
};

/** A line of a purchase order: qty and price in the base unit, or a pack, never both. */
export const PurchaseOrderLineBody = z.union([
  z.strictObject({ ...common, qty, unitPrice: price }),
  z.strictObject({ ...common, pack: PackBody }),
]);

/** A line of a purchase invoice, the same with what only an invoice says. */
export const PurchaseInvoiceLineBody = z.union([
  z.strictObject({ ...common, ...invoiceOnly, qty, unitPrice: price }),
  z.strictObject({ ...common, ...invoiceOnly, pack: PackBody }),
]);
