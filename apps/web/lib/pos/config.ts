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
}

/** Highest discount a cashier may give without a supervisor (approved prototype). */
export const MAX_DISCOUNT = 10;

export interface ReceiptData {
  at: string;
  /** `tax` is missing on receipts saved before returns existed. */
  lines: { name: string; qty: number; unitPrice?: string; net: string; tax?: string }[];
  /** On a return: the receipt it takes back, and why. */
  returnOf?: { number: string; reason: string };
  discountPercent: string;
  net: string;
  tax: string;
  total: string;
  tendered: string;
  change: string;
  companyName: string;
  vatNumber?: string | null;
}
