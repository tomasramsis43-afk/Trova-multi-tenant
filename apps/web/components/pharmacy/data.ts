'use client';

export const PHARM = '/v1/pharmacy';

export interface Drug {
  itemId: string;
  sku: string;
  barcode: string | null;
  name: string;
  /** What the customer pays where the item is priced with the tax inside. */
  salePrice: string | null;
  tracking: 'none' | 'batch' | 'serial';
  ingredient: string | null;
  strength: string | null;
  form: string | null;
  manufacturer: string | null;
  prescription: boolean;
  scanUnit?: string | null;
  controlled: boolean;
  qty: string;
  nextExpiry: string | null;
  /** On an alternative. */
  sameStrengthAndForm?: boolean;
}

export interface ExpiryRow {
  itemId: string;
  name: string;
  warehouse: string;
  lotCode: string;
  qty: string;
  expiryDate: string;
  daysLeft: number;
  cost: string;
}

/** 4.0000 reads as 4. */
export const shortQty = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

/** The strength and form under a medicine's name. */
export const describeDrug = (d: {
  ingredient: string | null;
  strength: string | null;
  form: string | null;
}) => [d.ingredient, d.strength, d.form].filter(Boolean).join(' · ');

export interface Insurer {
  id: string;
  name: string;
  copayPercent: number;
  copayMax: string | null;
  isActive: boolean;
}

export interface DispenseQuote {
  warnings?: import('./interactions').Warning[];
  lines: { itemId: string; name: string; qty: string; lotCode?: string; amount: string }[];
  total: string;
  copayPercent: number;
  patientShare: string;
  insurerShare: string;
}

export interface Claim {
  id: string;
  date: string;
  insurer: string;
  patient: string;
  memberNo: string | null;
  approvalNo: string | null;
  invoiceId: string;
  invoice: string | null;
  amount: string;
  patientShare: string;
  owed: string;
  patientDue: string;
  refundDue: boolean;
  status: 'open' | 'paid' | 'cancelled';
}
