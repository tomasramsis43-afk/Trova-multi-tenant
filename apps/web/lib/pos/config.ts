/** Lines per sale the server accepts (apps/api/src/pos/pos.service.ts). */
export const MAX_LINES = 200;

/** What the till needs to know about itself while offline. */
export interface PosConfig {
  companyId: string;
  companyName: string;
  currency: string;
  countryCode: string;
  deviceName: string;
  deviceCode: string;
  /** Printed on receipts. Absent until the server has been asked for it. */
  vatNumber?: string | null;
  logo?: string | null;
  /** The registered name, which the tax code carries. */
  legalName?: string;
  /** Saudi simplified invoices carry the tax code. */
  taxQr?: boolean;
}

/** A way to pay besides cash, as `GET /v1/pos/devices/:id/state` lists them. */
export interface PaymentMethod {
  id: string;
  name: string;
  /** Paid from a gift card or prepaid balance: needs its code, checked with the server. */
  isGiftCard?: boolean;
}

/** Highest discount a cashier may give without a supervisor (approved prototype). */
export const MAX_DISCOUNT = 10;

export interface ReceiptData {
  at: string;
  /** `tax` is missing on receipts saved before returns existed. */
  lines: {
    name: string;
    /** Batch or serial number. */
    lot?: string;
    qty: number;
    unitPrice?: string;
    /** `unitPrice` was what the customer pays: a return made offline splits it that way. */
    priceIncludesTax?: true;
    net: string;
    tax?: string;
  }[];
  /** What was paid (or handed back) by other means than cash. */
  payments?: { name: string; amount: string }[];
  /** The restaurant order the sale paid, as "طلب 12، طاولة 3". */
  order?: string;
  /** On a return: the receipt it takes back, and why. */
  returnOf?: { number: string; reason: string };
  discountPercent: string;
  net: string;
  tax: string;
  total: string;
  /** Loyalty points spent on this sale and earned by it. */
  loyalty?: { used: number; earned: number };
  tendered: string;
  change: string;
  companyName: string;
  vatNumber?: string | null;
  taxQr?: boolean;
  legalName?: string;
}
