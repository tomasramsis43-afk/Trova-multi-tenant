import { add, compare, div, mul, round, sub } from '@trova/money';

/**
 * An invoice or credit note in the format of the Egyptian Tax Authority.
 * https://sdk.invoicing.eta.gov.eg/documents/invoice-v1-0/ (read 2026-12-22).
 */

/**
 * 0.9 is 1.0 without the signature check, and only the authority's test environment takes it.
 * Sending 1.0 needs a CAdES-BES signature made with the company's own token (docs/COMPLIANCE.md).
 */
export const UNSIGNED_VERSION = '0.9';

/** The authority takes at most five decimals. */
const SCALE = 5;
const VAT = 'T1';
/** The standard rate, which has a subtype of its own. Any other rate is "other tax rates". */
const STANDARD_RATE = 14;

export const CODE_TYPES = ['GS1', 'EGS'] as const;
export type CodeType = (typeof CODE_TYPES)[number];

/** Subtypes that say why a line carries no VAT. */
export const NO_TAX_SUBTYPES = [
  'V001',
  'V002',
  'V003',
  'V004',
  'V005',
  'V006',
  'V007',
  'V008',
] as const;
/** The unit codes offered to people, out of the authority's longer list. */
export const UNITS = [
  'EA',
  'C62',
  'KGM',
  'GRM',
  'TNE',
  'LTR',
  'M',
  'MTK',
  'BOX',
  'CT',
  'PK',
  'HUR',
  'DAY',
  'MON',
] as const;

/** Null: a person has to choose, because the category alone does not say why. */
export function vatSubtype(t: {
  category: string;
  rate: string;
  etaSubtype: string | null;
}): string | null {
  if (t.category === 'S') return Number(t.rate) === STANDARD_RATE ? 'V009' : 'V010';
  return t.etaSubtype ?? (t.category === 'O' ? 'V004' : null);
}

export interface EtaAddress {
  country: string;
  governate: string;
  regionCity: string;
  street: string;
  buildingNumber: string;
  postalCode?: string;
}
/** B: a registered business. P: a person. F: a foreigner. */
export interface EtaReceiver {
  type: 'B' | 'P' | 'F';
  id?: string;
  name?: string;
  address?: EtaAddress;
}
export interface EtaLine {
  description: string;
  itemType: string;
  itemCode: string;
  unitType: string;
  internalCode: string;
  qty: string;
  unitPrice: string;
  /** For the whole line. */
  discount: string;
  rate: string;
  subType: string;
}
export interface EtaDraft {
  type: 'I' | 'C';
  number: string;
  /** To the second, in UTC. */
  issuedAt: string;
  activityCode: string;
  issuer: { id: string; name: string; branchCode: string; address: EtaAddress };
  receiver: EtaReceiver;
  /** Credit note: the authority's numbers of the invoices it corrects. */
  references: string[];
  lines: EtaLine[];
}

const fixed = (v: string) => round(v, SCALE);
/** The format wants JSON numbers. Fifteen digits survive that, enough for ten billion pounds. */
const num = (v: string) => Number(v);

function lineOf(l: EtaLine) {
  // Everything follows from the numbers that are sent, so the authority's own sums agree.
  const price = fixed(l.unitPrice);
  const sales = fixed(mul(l.qty, price));
  const discount = fixed(l.discount);
  const net = sub(sales, discount);
  const tax = fixed(div(mul(net, l.rate), '100', 10));
  return { price, sales, discount, net, tax, total: add(net, tax) };
}

/** The share of a sold line's discount that belongs to the returned quantity. */
export function discountShare(discount: string, sold: string, returned: string): string {
  return div(mul(discount, returned), sold, SCALE);
}

/**
 * A line sold by the pack. Its base price is rounded to six decimals, so quantity times that
 * price can miss the book net. The price sent comes from the pack price, rounded up and never
 * under the net, and the discount closes the gap: ETA's net is exactly the invoice's.
 */
export function packPricing(
  qty: string,
  packPrice: string,
  packFactor: string,
  net: string,
): { unitPrice: string; discount: string } {
  // Both sides times the factor, so there is one division and one rounding.
  const gross = mul(qty, packPrice);
  const floor = mul(net, packFactor);
  const unitPrice = div(
    compare(gross, floor) > 0 ? gross : floor,
    mul(qty, packFactor),
    SCALE,
    'up',
  );
  return { unitPrice, discount: sub(fixed(mul(qty, unitPrice)), net) };
}

/**
 * A line priced with the tax inside. The authority adds the tax to the net it is sent, so the
 * net sent is the one that comes back to what was paid: the book line's net and tax together.
 * `packFactor` is 1 on a line in the base unit.
 */
export function insidePricing(
  qty: string,
  grossPrice: string,
  packFactor: string,
  rate: string,
  net: string,
  tax: string,
): { unitPrice: string; discount: string } {
  const withTax = add('1', div(rate, '100', SCALE));
  const beforeTax = div(add(net, tax), withTax, SCALE);
  return packPricing(qty, grossPrice, mul(packFactor, withTax), beforeTax);
}

export function etaDocument(d: EtaDraft): Record<string, unknown> {
  const lines = d.lines.map((l) => ({ l, ...lineOf(l) }));
  const sum = (key: 'sales' | 'discount' | 'net' | 'tax' | 'total') =>
    num(add('0', ...lines.map((x) => x[key])));
  return {
    issuer: {
      address: { branchID: d.issuer.branchCode, ...d.issuer.address },
      type: 'B',
      id: d.issuer.id,
      name: d.issuer.name,
    },
    receiver: d.receiver,
    documentType: d.type,
    documentTypeVersion: UNSIGNED_VERSION,
    dateTimeIssued: d.issuedAt,
    taxpayerActivityCode: d.activityCode,
    internalID: d.number,
    ...(d.type === 'C' ? { references: d.references } : {}),
    invoiceLines: lines.map(({ l, ...x }) => ({
      description: l.description,
      itemType: l.itemType,
      itemCode: l.itemCode,
      unitType: l.unitType,
      quantity: num(l.qty),
      internalCode: l.internalCode,
      salesTotal: num(x.sales),
      total: num(x.total),
      valueDifference: 0,
      totalTaxableFees: 0,
      netTotal: num(x.net),
      itemsDiscount: 0,
      unitValue: { currencySold: 'EGP', amountEGP: num(x.price) },
      discount: { amount: num(x.discount) },
      taxableItems: [{ taxType: VAT, amount: num(x.tax), subType: l.subType, rate: num(l.rate) }],
    })),
    totalDiscountAmount: sum('discount'),
    totalSalesAmount: sum('sales'),
    netAmount: sum('net'),
    taxTotals: [{ taxType: VAT, amount: sum('tax') }],
    totalAmount: sum('total'),
    extraDiscountAmount: 0,
    totalItemsDiscountAmount: 0,
  };
}
