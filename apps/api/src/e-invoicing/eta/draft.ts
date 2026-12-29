import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { fmt } from '../../accounting/dates.js';
import { documentQuantity } from '../../sales/price-note.js';
import type { EtaSource } from '../queue.js';
import type { Problem } from '../zatca/client.js';
import {
  discountShare,
  insidePricing,
  packPricing,
  vatSubtype,
  type EtaAddress,
  type EtaDraft,
  type EtaLine,
  type EtaReceiver,
} from './document.js';

/** From this total on, a private buyer is named with their national ID (ETA, May 2024). */
const NAMED_BUYER_FROM = '25000';
const HEAD_OFFICE = '0';

/** People write the registration number as 123-456-789. */
export const registrationNumber = (v: string | null) => (v ?? '').replace(/[\s-]/g, '');
const REGISTRATION = /^\d{9}$/;
const NATIONAL_ID = /^\d{14}$/;

interface AddressParts {
  street: string | null;
  buildingNo: string | null;
  district: string | null;
  city: string | null;
  postalCode: string | null;
}
const ADDRESS = {
  street: true,
  buildingNo: true,
  district: true,
  city: true,
  postalCode: true,
} as const;

/** `city` holds the governorate and `district` the city or area: the form says so in Egypt. */
function addressOf(a: AddressParts): EtaAddress | null {
  if (!a.city || !a.district || !a.street || !a.buildingNo) return null;
  return {
    country: 'EG',
    governate: a.city,
    regionCity: a.district,
    street: a.street,
    buildingNumber: a.buildingNo,
    ...(a.postalCode ? { postalCode: a.postalCode } : {}),
  };
}

export async function etaSeller(tx: TenantTx, tenantId: string) {
  const t = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: {
      legalName: true,
      vatNumber: true,
      baseCurrency: true,
      timezone: true,
      ...ADDRESS,
    },
  });
  const id = registrationNumber(t.vatNumber);
  const address = addressOf(t);
  const problems: Problem[] = [];
  if (!REGISTRATION.test(id)) problems.push({ code: 'ETA_SELLER_NUMBER_INVALID' });
  if (!address) problems.push({ code: 'ETA_SELLER_ADDRESS_INCOMPLETE' });
  if (t.baseCurrency !== 'EGP') problems.push({ code: 'ETA_CURRENCY_UNSUPPORTED' });
  return { id, name: t.legalName, address, timezone: t.timezone, problems };
}

export const ETA_CUSTOMER_SELECT = {
  nameAr: true,
  vatNumber: true,
  countryCode: true,
  idScheme: true,
  idNumber: true,
  ...ADDRESS,
} as const;
interface CustomerRow extends AddressParts {
  nameAr: string;
  vatNumber: string | null;
  countryCode: string | null;
  idScheme: string | null;
  idNumber: string | null;
}

/** The buyer, with whatever is missing from their record for a document of this total. */
export function receiverOf(
  c: CustomerRow,
  sellerId: string,
  total: string,
): { receiver: EtaReceiver; problems: Problem[] } {
  const problems: Problem[] = [];
  const address = addressOf(c);
  const full = (type: EtaReceiver['type'], id: string): EtaReceiver => {
    if (!address) problems.push({ code: 'ETA_BUYER_ADDRESS_INCOMPLETE' });
    return { type, id, name: c.nameAr, ...(address ? { address } : {}) };
  };
  if (c.countryCode && c.countryCode !== 'EG') {
    return { receiver: { type: 'F' }, problems: [{ code: 'ETA_EXPORT_UNSUPPORTED' }] };
  }
  if (c.vatNumber) {
    const id = registrationNumber(c.vatNumber);
    if (!REGISTRATION.test(id)) problems.push({ code: 'ETA_BUYER_NUMBER_INVALID' });
    else if (id === sellerId) problems.push({ code: 'BUYER_IS_SELLER' });
    return { receiver: full('B', id), problems };
  }
  if (c.idScheme === 'PAS' && c.idNumber) return { receiver: full('F', c.idNumber), problems };
  // Below the limit a private buyer is not named, so nothing about them is sent.
  if (compare(total, NAMED_BUYER_FROM) < 0) return { receiver: { type: 'P' }, problems };
  if (c.idScheme !== 'NID' || !NATIONAL_ID.test(c.idNumber ?? '')) {
    problems.push({ code: 'ETA_BUYER_NATIONAL_ID_MISSING' });
  }
  return { receiver: full('P', c.idNumber ?? ''), problems };
}

const second = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;

/** The moment of posting, or noon of the document's own day when it was entered for another. */
function issuedAt(day: string, postedAt: Date, timezone: string): string {
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(postedAt);
  return day === local ? second(postedAt) : `${day}T12:00:00Z`;
}

interface RawLine {
  itemId: string;
  taxCodeId: string;
  description: string | null;
  qty: string;
  unitPrice: string;
  discount: string;
  rate: string;
}

async function rawDocument(tx: TenantTx, source: EtaSource) {
  if ('invoiceId' in source) {
    const d = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: source.invoiceId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    const lines = d.lines.map((l): RawLine => ({
      itemId: l.itemId,
      taxCodeId: l.taxCodeId,
      description: l.description,
      qty: l.qty.toFixed(),
      unitPrice: l.unitPrice.toFixed(),
      discount: l.discount.toFixed(),
      rate: l.taxRate.toFixed(),
      ...(l.grossUnitPrice
        ? insidePricing(
            l.qty.toFixed(),
            l.grossUnitPrice.toFixed(),
            l.packFactor?.toFixed() ?? '1',
            l.taxRate.toFixed(),
            l.net.toFixed(),
            l.tax.toFixed(),
          )
        : l.packPrice &&
          packPricing(
            l.qty.toFixed(),
            l.packPrice.toFixed(),
            l.packFactor!.toFixed(),
            l.net.toFixed(),
          )),
    }));
    return { doc: d, foreign: d.currency !== null, corrects: null, lines };
  }
  const d = await tx.salesCreditNote.findUniqueOrThrow({
    where: { id: source.creditNoteId },
    include: { lines: { orderBy: { lineNo: 'asc' } } },
  });
  const sold = new Map(
    (await tx.salesInvoiceLine.findMany({ where: { invoiceId: d.invoiceId } })).map((l) => [
      l.lineNo,
      l,
    ]),
  );
  // Lines whose price was lowered before this note: the sale's price no longer gives their net.
  const lowered = new Set(
    (
      await tx.salesCreditNoteLine.findMany({
        where: {
          qty: 0,
          creditNote: { invoiceId: d.invoiceId, status: 'posted', postedAt: { lt: d.postedAt! } },
        },
        select: { invoiceLineNo: true },
      })
    ).map((l) => l.invoiceLineNo),
  );
  const lines = d.lines.map((l): RawLine => {
    const s = sold.get(l.invoiceLineNo)!;
    const own = { itemId: s.itemId, taxCodeId: s.taxCodeId, description: s.description };
    const rate = s.taxRate.toFixed();
    // A price reduction is one of itself at the amount taken off.
    if (l.qty.isZero()) {
      const one = documentQuantity('0', l.net.toFixed(), s.unitPrice.toFixed());
      return { ...own, ...one, discount: '0', rate };
    }
    if (lowered.has(l.invoiceLineNo)) {
      return {
        ...own,
        qty: l.qty.toFixed(),
        // No price to start from: the net alone sets it.
        ...packPricing(l.qty.toFixed(), '0', '1', l.net.toFixed()),
        rate,
      };
    }
    return {
      itemId: s.itemId,
      taxCodeId: s.taxCodeId,
      description: s.description,
      qty: l.qty.toFixed(),
      unitPrice: s.unitPrice.toFixed(),
      discount: discountShare(s.discount.toFixed(), s.qty.toFixed(), l.qty.toFixed()),
      rate: s.taxRate.toFixed(),
      ...(s.grossUnitPrice
        ? insidePricing(
            l.qty.toFixed(),
            s.grossUnitPrice.toFixed(),
            s.packFactor?.toFixed() ?? '1',
            s.taxRate.toFixed(),
            l.net.toFixed(),
            l.tax.toFixed(),
          )
        : s.packPrice &&
          packPricing(
            l.qty.toFixed(),
            s.packPrice.toFixed(),
            s.packFactor!.toFixed(),
            l.net.toFixed(),
          )),
    };
  });
  const { currency } = await tx.salesInvoice.findUniqueOrThrow({
    where: { id: d.invoiceId },
    select: { currency: true },
  });
  return { doc: d, foreign: currency !== null, corrects: d.invoiceId, lines };
}

export type EtaDrafted =
  | { state: 'ok'; draft: EtaDraft }
  | { state: 'blocked'; problems: Problem[] }
  /** The invoice a credit note corrects is still on its way: try again later. */
  | { state: 'waiting' };

/** Turns a posted invoice or credit note into ETA's document, or says what is missing. */
export async function etaDraft(
  tx: TenantTx,
  tenantId: string,
  source: EtaSource,
  connection: { registrationNumber: string; activityCode: string },
): Promise<EtaDrafted> {
  const { doc, foreign, corrects, lines: raw } = await rawDocument(tx, source);
  // The amounts above are the base ones: a document built from them would state wrong figures.
  if (foreign) return { state: 'blocked', problems: [{ code: 'FX_EINVOICE_UNSUPPORTED' }] };
  const seller = await etaSeller(tx, tenantId);
  const problems = [...seller.problems];
  if (!problems.length && seller.id !== connection.registrationNumber) {
    problems.push({ code: 'ETA_SELLER_CHANGED' });
  }

  let reference: string | null = null;
  if (corrects) {
    const original = await tx.etaDocument.findFirst({
      where: { invoiceId: corrects },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { status: true, uuid: true },
    });
    if (original?.status === 'valid') reference = original.uuid;
    else if (['pending', 'built', 'submitted'].includes(original?.status ?? '')) {
      return { state: 'waiting' };
    } else problems.push({ code: 'ETA_ORIGINAL_NOT_ACCEPTED' });
  }

  const items = new Map(
    (
      await tx.item.findMany({
        where: { id: { in: raw.map((l) => l.itemId) } },
        select: {
          id: true,
          sku: true,
          nameAr: true,
          etaCodeType: true,
          etaCode: true,
          etaUnit: true,
        },
      })
    ).map((i) => [i.id, i]),
  );
  const taxes = new Map(
    (
      await tx.taxCode.findMany({
        where: { id: { in: raw.map((l) => l.taxCodeId) } },
        select: { id: true, code: true, category: true, etaSubtype: true },
      })
    ).map((t) => [t.id, t]),
  );
  const uncoded = new Set<string>();
  const untold = new Set<string>();
  const lines = raw.map((l): EtaLine => {
    const item = items.get(l.itemId)!;
    const tax = taxes.get(l.taxCodeId)!;
    const subType = vatSubtype({ ...tax, rate: l.rate });
    if (!item.etaCode) uncoded.add(item.sku);
    if (!subType) untold.add(tax.code);
    return {
      description: l.description ?? item.nameAr,
      itemType: item.etaCodeType ?? '',
      itemCode: item.etaCode ?? '',
      unitType: item.etaUnit ?? '',
      internalCode: item.sku,
      qty: l.qty,
      unitPrice: l.unitPrice,
      discount: l.discount,
      rate: l.rate,
      subType: subType ?? '',
    };
  });
  for (const sku of uncoded) problems.push({ code: 'ETA_ITEM_CODE_MISSING', message: sku });
  for (const code of untold) problems.push({ code: 'ETA_TAX_SUBTYPE_MISSING', message: code });
  if (lines.some((l) => compare(l.qty, '0') <= 0)) problems.push({ code: 'QUANTITY_INVALID' });

  const customer = await tx.customer.findUniqueOrThrow({
    where: { id: doc.customerId },
    select: ETA_CUSTOMER_SELECT,
  });
  const buyer = receiverOf(customer, seller.id, doc.total.toFixed());
  problems.push(...buyer.problems);

  const issued = issuedAt(fmt(doc.date), doc.postedAt ?? new Date(), seller.timezone);
  if (new Date(issued) > new Date()) problems.push({ code: 'FUTURE_DATE' });
  if (problems.length) return { state: 'blocked', problems };

  const branch = await tx.branch.findUniqueOrThrow({
    where: { id: doc.branchId },
    select: { etaCode: true },
  });
  return {
    state: 'ok',
    draft: {
      type: corrects ? 'C' : 'I',
      number: doc.number!,
      issuedAt: issued,
      activityCode: connection.activityCode,
      issuer: {
        id: seller.id,
        name: seller.name,
        branchCode: branch.etaCode ?? HEAD_OFFICE,
        address: seller.address!,
      },
      receiver: buyer.receiver,
      references: reference ? [reference] : [],
      lines,
    },
  };
}
