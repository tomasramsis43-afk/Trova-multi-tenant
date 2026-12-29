import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { fmt } from '../accounting/dates.js';
import { documentQuantity } from '../sales/price-note.js';
import type { Source } from './queue.js';
import type { Problem } from './zatca/client.js';
import {
  EXEMPTIONS,
  exemptionFits,
  OUT_OF_SCOPE,
  PERSON_SCHEMES,
  type Address,
  type DocLine,
  type Party,
  type TaxDocument,
} from './zatca/ubl.js';

/** Everything about a tax document except its place in the unit's chain. */
export type Draft = Omit<TaxDocument, 'uuid' | 'counter' | 'previousHash'>;
export type Drafted = { ok: true; draft: Draft } | { ok: false; problems: Problem[] };

export const SA_VAT = /^3\d{13}3$/;
/** These reliefs are for citizens, so ZATCA wants the buyer's national ID on the document. */
const NEEDS_NATIONAL_ID = new Set(['VATEX-SA-EDU', 'VATEX-SA-HEA']);

const SELLER_SELECT = {
  legalName: true,
  vatNumber: true,
  crNumber: true,
  street: true,
  buildingNo: true,
  district: true,
  city: true,
  postalCode: true,
  timezone: true,
} as const;

/** A Saudi address as ZATCA checks it: every part there, four and five digits. */
function saudiAddressGap(a: Omit<Address, 'countryCode'>): boolean {
  return !(
    a.street &&
    a.district &&
    a.city &&
    /^\d{4}$/.test(a.buildingNo ?? '') &&
    /^\d{5}$/.test(a.postalCode ?? '')
  );
}

export async function sellerOf(
  tx: TenantTx,
  tenantId: string,
): Promise<{ party: Party; timezone: string; problems: Problem[] }> {
  const t = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: SELLER_SELECT,
  });
  const problems: Problem[] = [];
  if (!SA_VAT.test(t.vatNumber ?? '')) problems.push({ code: 'SELLER_VAT_INVALID' });
  if (!/^[0-9A-Za-z]+$/.test(t.crNumber ?? '')) problems.push({ code: 'SELLER_CR_MISSING' });
  if (saudiAddressGap(t)) problems.push({ code: 'SELLER_ADDRESS_INCOMPLETE' });
  return {
    party: {
      name: t.legalName,
      vatNumber: t.vatNumber,
      id: { scheme: 'CRN', number: t.crNumber ?? '' },
      address: { ...addressOf(t), countryCode: 'SA' },
    },
    timezone: t.timezone,
    problems,
  };
}

function addressOf(a: Omit<Address, 'countryCode'>): Omit<Address, 'countryCode'> {
  return {
    street: a.street,
    buildingNo: a.buildingNo,
    district: a.district,
    city: a.city,
    postalCode: a.postalCode,
  };
}

interface CustomerRow extends Omit<Address, 'countryCode'> {
  nameAr: string;
  vatNumber: string | null;
  countryCode: string | null;
  idScheme: string | null;
  idNumber: string | null;
}
export const CUSTOMER_SELECT = {
  nameAr: true,
  vatNumber: true,
  countryCode: true,
  idScheme: true,
  idNumber: true,
  street: true,
  buildingNo: true,
  district: true,
  city: true,
  postalCode: true,
} as const;

/** A business buyer gets a standard tax invoice, everyone else a simplified one. */
export function isBusiness(c: Pick<CustomerRow, 'vatNumber' | 'idScheme'>): boolean {
  return Boolean(c.vatNumber) || (c.idScheme !== null && !PERSON_SCHEMES.has(c.idScheme));
}

/** The buyer on a standard invoice, with whatever is missing from their record. */
export function businessBuyer(
  c: CustomerRow,
  sellerVat: string | null,
): { party: Party; foreign: boolean; problems: Problem[] } {
  const country = c.countryCode ?? 'SA';
  const foreign = country !== 'SA';
  const problems: Problem[] = [];
  const id = c.idScheme && c.idNumber ? { scheme: c.idScheme, number: c.idNumber } : null;
  if (foreign) {
    if (!c.street || !c.city) problems.push({ code: 'BUYER_ADDRESS_INCOMPLETE' });
  } else {
    if (c.vatNumber && !SA_VAT.test(c.vatNumber)) problems.push({ code: 'BUYER_VAT_INVALID' });
    if (c.vatNumber && c.vatNumber === sellerVat) problems.push({ code: 'BUYER_IS_SELLER' });
    if (saudiAddressGap(c)) problems.push({ code: 'BUYER_ADDRESS_INCOMPLETE' });
  }
  // A foreign tax number is not a Saudi one: it goes in as "other" identification.
  const foreignNumber = c.vatNumber?.replace(/[^0-9A-Za-z]/g, '');
  return {
    party: {
      name: c.nameAr,
      vatNumber: foreign ? null : c.vatNumber,
      id: id ?? (foreign && foreignNumber ? { scheme: 'OTH', number: foreignNumber } : null),
      address: { ...addressOf(c), countryCode: country },
    },
    foreign,
    problems,
  };
}

/** The document's day in the company's own clock, and the time that goes with it. */
function issuedAt(
  day: string,
  at: Date,
  timezone: string,
): { date: string; time: string; today: string } {
  const local = (d: Date) =>
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: timezone,
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(d);
  const [date, time] = local(at).split(' ') as [string, string];
  // Entered for an earlier day: the moment is not known.
  return {
    date: day,
    time: date === day ? time : '00:00:00',
    today: local(new Date()).slice(0, 10),
  };
}

interface RawLine {
  /** None on an advance, which is described instead. */
  itemId: string | null;
  description: string | null;
  qty: string;
  unitPrice: string;
  net: string;
  tax: string;
  rate: string;
  taxCodeId: string;
}

/** An advance invoice, or a release of it, as a document of one line. */
async function rawAdvance(
  tx: TenantTx,
  source: { advanceId: string } | { advanceReleaseId: string },
) {
  const release =
    'advanceReleaseId' in source
      ? await tx.salesAdvanceRelease.findUniqueOrThrow({
          where: { id: source.advanceReleaseId },
        })
      : null;
  const advance = await tx.salesAdvanceInvoice.findUniqueOrThrow({
    where: { id: release ? release.advanceId : (source as { advanceId: string }).advanceId },
  });
  const { customerId } = await tx.salesReceipt.findUniqueOrThrow({
    where: { id: advance.receiptId },
    select: { customerId: true },
  });
  const d = release ?? advance;
  const reasons: Record<string, string> = {
    allocation: 'تسوية الدفعة المقدمة على فاتورة',
    refund: 'رد الدفعة المقدمة',
    reversal: 'إلغاء سند القبض',
  };
  return {
    doc: { customerId, number: d.number, date: d.date, postedAt: d.createdAt },
    foreign: false,
    reason: release ? reasons[release.reason]! : null,
    corrects: release ? advance.number : null,
    original: { advanceId: advance.id },
    lines: [
      {
        itemId: null,
        description: 'دفعة مقدمة',
        taxCodeId: advance.taxCodeId,
        rate: advance.rate.toFixed(),
        qty: '1',
        unitPrice: d.net.toFixed(),
        net: d.net.toFixed(),
        tax: d.tax.toFixed(),
      } satisfies RawLine,
    ],
  };
}

async function rawLines(tx: TenantTx, source: Source) {
  if ('advanceId' in source || 'advanceReleaseId' in source) return rawAdvance(tx, source);
  if ('invoiceId' in source) {
    const d = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: source.invoiceId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    // A debit note: it points at the invoice it adds to.
    const original = d.correctsInvoiceId
      ? await tx.salesInvoice.findUniqueOrThrow({
          where: { id: d.correctsInvoiceId },
          select: { id: true, number: true },
        })
      : null;
    return {
      doc: d,
      foreign: d.currency !== null,
      reason: d.correctionReason,
      corrects: original?.number ?? null,
      original: { invoiceId: original?.id ?? d.id },
      lines: d.lines.map((l): RawLine => ({
        ...l,
        qty: l.qty.toFixed(),
        unitPrice: l.unitPrice.toFixed(),
        net: l.net.toFixed(),
        tax: l.tax.toFixed(),
        rate: l.taxRate.toFixed(),
      })),
    };
  }
  const d = await tx.salesCreditNote.findUniqueOrThrow({
    where: { id: source.creditNoteId },
    include: { lines: { orderBy: { lineNo: 'asc' } } },
  });
  const invoice = await tx.salesInvoice.findUniqueOrThrow({
    where: { id: d.invoiceId },
    include: { lines: true },
  });
  const sold = new Map(invoice.lines.map((l) => [l.lineNo, l]));
  return {
    doc: d,
    foreign: invoice.currency !== null,
    reason: d.reason,
    corrects: invoice.number,
    original: { invoiceId: invoice.id },
    lines: d.lines.map((l): RawLine => {
      const s = sold.get(l.invoiceLineNo)!;
      return {
        itemId: s.itemId,
        description: s.description,
        taxCodeId: s.taxCodeId,
        rate: s.taxRate.toFixed(),
        ...documentQuantity(l.qty.toFixed(), l.net.toFixed(), s.unitPrice.toFixed()),
        net: l.net.toFixed(),
        tax: l.tax.toFixed(),
      };
    }),
  };
}

/** Turns a posted invoice, note or advance into a tax document, or says what is missing. */
export async function draftOf(tx: TenantTx, tenantId: string, source: Source): Promise<Drafted> {
  const {
    doc,
    foreign,
    reason,
    corrects,
    original: first,
    lines: raw,
  } = await rawLines(tx, source);
  // The amounts above are the base ones: a document built from them would state wrong figures.
  if (foreign) return { ok: false, problems: [{ code: 'FX_EINVOICE_UNSUPPORTED' }] };
  const seller = await sellerOf(tx, tenantId);
  const problems = [...seller.problems];

  const items = new Map(
    (
      await tx.item.findMany({
        where: { id: { in: raw.flatMap((l) => l.itemId ?? []) } },
        select: { id: true, nameAr: true },
      })
    ).map((i) => [i.id, i.nameAr]),
  );
  const taxes = new Map(
    (
      await tx.taxCode.findMany({
        where: { id: { in: raw.map((l) => l.taxCodeId) } },
        select: { id: true, code: true, nameAr: true, category: true, exemptionCode: true },
      })
    ).map((t) => [t.id, t]),
  );

  const flagged = new Set<string>();
  const lines = raw.map((l): DocLine => {
    const t = taxes.get(l.taxCodeId)!;
    const category = t.category as DocLine['category'];
    let exemption: DocLine['exemption'] = null;
    if (category === 'O') exemption = { code: OUT_OF_SCOPE, text: t.nameAr };
    else if (category !== 'S') {
      const known =
        t.exemptionCode && exemptionFits(t.exemptionCode, category)
          ? EXEMPTIONS[t.exemptionCode]
          : undefined;
      if (known) exemption = { code: t.exemptionCode!, text: known.text };
      else if (!flagged.has(t.id)) problems.push({ code: 'EXEMPTION_MISSING', message: t.code });
    } else if (![5, 15].includes(Number(l.rate)) && !flagged.has(t.id)) {
      problems.push({ code: 'TAX_RATE_INVALID', message: t.code });
    }
    flagged.add(t.id);
    return {
      name: l.description ?? items.get(l.itemId ?? '') ?? '-',
      qty: l.qty,
      unitPrice: l.unitPrice,
      net: l.net,
      tax: l.tax,
      rate: l.rate,
      category,
      exemption,
    };
  });

  const customer = await tx.customer.findUniqueOrThrow({
    where: { id: doc.customerId },
    select: CUSTOMER_SELECT,
  });
  // A note is of the same kind as the invoice it corrects, whatever changed since.
  const original =
    corrects !== null
      ? await tx.einvoiceDocument.findFirst({
          where: { ...first, simplified: { not: null } },
          orderBy: { createdAt: 'desc' },
          select: { simplified: true },
        })
      : null;
  const simplified = original?.simplified ?? !isBusiness(customer);
  let buyer: Party | null = null;
  let exported = false;
  if (!simplified) {
    const b = businessBuyer(customer, seller.party.vatNumber);
    problems.push(...b.problems);
    buyer = b.party;
    exported = b.foreign;
  }
  if (lines.some((l) => l.exemption && NEEDS_NATIONAL_ID.has(l.exemption.code))) {
    if (customer.idScheme !== 'NAT') problems.push({ code: 'BUYER_NATIONAL_ID_MISSING' });
    // The only case where a private person is named to the authority.
    buyer ??= {
      name: customer.nameAr,
      vatNumber: null,
      id: { scheme: 'NAT', number: customer.idNumber ?? '' },
      address: null,
    };
  }

  const till =
    'invoiceId' in source || 'creditNoteId' in source
      ? await tx.posSale.findFirst({ where: source, select: { soldAt: true } })
      : null;
  const { today, ...issued } = issuedAt(
    fmt(doc.date),
    till?.soldAt ?? doc.postedAt ?? new Date(),
    seller.timezone,
  );
  if (issued.date > today) problems.push({ code: 'FUTURE_DATE' });
  if (lines.some((l) => compare(l.qty, '0') <= 0)) problems.push({ code: 'QUANTITY_INVALID' });

  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    draft: {
      type:
        'advanceId' in source
          ? '386'
          : !('invoiceId' in source)
            ? '381'
            : corrects !== null
              ? '383'
              : '388',
      simplified,
      exported,
      number: doc.number!,
      ...issued,
      corrects: corrects ? { number: corrects, reason: reason ?? '-' } : null,
      seller: seller.party,
      buyer,
      lines,
    },
  };
}
