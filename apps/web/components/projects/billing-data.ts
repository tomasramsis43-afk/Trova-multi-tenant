// What GET /v1/projects/:id/billing answers, and the target every project invoice needs.

export interface Billing {
  billingRate: string | null;
  retentionPercent: string | null;
  people: { userId: string; rate: string }[];
  billedMilestoneIds: string[];
  unbilledMinutes: number;
  /** An approved change order: items move only through another one. Missing on an older server. */
  contractLocked?: boolean;
  contract: {
    id: string;
    description: string;
    qty: string;
    unitPrice: string;
    claimedQty: string;
  }[];
  claims: {
    id: string;
    number: number;
    date: string;
    invoiceId: string;
    invoiceNumber: string | null;
    status?: string;
    total: string;
    retention: string;
    advance: string;
  }[];
  retentionHeld: string;
  advanceAvailable: string;
  /** What the company set up to bill with. Both are missing on an older server. */
  defaults?: {
    warehouseId: string | null;
    itemId: string | null;
    taxCodeId: string | null;
    zeroTaxCodeId: string | null;
    taxRate: string | null;
  };
  vatRegistered?: boolean;
}

export interface Target {
  date: string;
  warehouseId: string;
  itemId: string;
  taxCodeId: string;
}

/** Sends one change and says whether it was accepted; errors are shown by the sender. */
export type Send = (
  path: string,
  method: 'POST' | 'PUT',
  body: unknown,
  done: string,
) => Promise<boolean>;
