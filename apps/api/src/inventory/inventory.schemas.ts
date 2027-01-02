import { z } from 'zod';

const code = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z._-]{1,40}$/);
const qty = z.string().regex(/^\d{1,16}(\.\d{1,4})?$/);
const price = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

export const WarehouseBody = z.strictObject({
  branchId: z.string().uuid(),
  code,
  nameAr: z.string().trim().min(1).max(160),
  nameEn: z.string().trim().min(1).max(160),
});
export const WarehousePatch = z.strictObject({
  nameAr: z.string().trim().min(1).max(160).optional(),
  nameEn: z.string().trim().min(1).max(160).optional(),
  isActive: z.boolean().optional(),
});
export const ItemBody = z.strictObject({
  sku: code,
  barcode: z.string().trim().min(1).max(64).nullable().default(null),
  nameAr: z.string().trim().min(1).max(200),
  nameEn: z.string().trim().min(1).max(200),
  baseUnit: z.string().trim().min(1).max(20),
  isStocked: z.boolean().default(true),
  tracking: z.enum(['none', 'batch', 'serial']).default('none'),
  reorderLevel: qty.nullable().default(null),
  salePrice: price.nullable().default(null),
  /** With the tax inside; `salePrice` is then worked out from it (item-price.ts). */
  salePriceGross: price.nullable().default(null),
  saleTaxCodeId: z.string().uuid().nullable().default(null),
  categoryId: z.string().uuid().nullable().default(null),
});
/** With a request id the item takes it, so sending the request again finds it. */
export const NewItemBody = ItemBody.extend({ requestId: z.string().uuid().optional() });
export const ItemPatch = z.strictObject({
  tracking: z.enum(['none', 'batch', 'serial']).optional(),
  barcode: z.string().trim().min(1).max(64).nullable().optional(),
  nameAr: z.string().trim().min(1).max(200).optional(),
  nameEn: z.string().trim().min(1).max(200).optional(),
  reorderLevel: qty.nullable().optional(),
  salePrice: price.nullable().optional(),
  salePriceGross: price.nullable().optional(),
  saleTaxCodeId: z.string().uuid().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  isActive: z.boolean().optional(),
});
export const CategoryBody = z.strictObject({
  nameAr: z.string().trim().min(1).max(80),
  nameEn: z.string().trim().min(1).max(80).nullable().default(null),
});
export const CategoryPatch = z.strictObject({
  nameAr: z.string().trim().min(1).max(80).optional(),
  nameEn: z.string().trim().min(1).max(80).nullable().optional(),
  isActive: z.boolean().optional(),
});
export const BarcodesBody = z.strictObject({
  barcodes: z.array(z.string().trim().min(1).max(64)).max(20),
});
export const UnitsBody = z.strictObject({
  units: z
    .array(
      z.strictObject({
        unit: z.string().trim().min(1).max(20),
        factor: z
          .string()
          .regex(/^\d{1,14}(\.\d{1,6})?$/)
          .refine((v) => Number(v) > 0),
      }),
    )
    .max(20),
});
export const SettingsBody = z.strictObject({
  costingMethod: z.enum(['weighted_average', 'fifo']).optional(),
  negativeStockPolicy: z.enum(['block', 'allow_with_warning']).optional(),
});
export const StockQuery = z.strictObject({
  itemId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
});
export const MovesQuery = z.strictObject({
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export const LotsQuery = z.strictObject({
  itemId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  expiringWithinDays: z.coerce.number().int().min(0).max(3650).optional(),
});
export const SlowQuery = z.strictObject({
  days: z.coerce.number().int().min(1).max(3650).default(90),
});
export const ItemsQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
