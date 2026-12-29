import { add, compare, div, isZero, mul, round, sub } from '@trova/money';

/** ZATCA's codes for an untaxed supply, with the category each belongs to and its official text. */
export const EXEMPTIONS: Record<string, { category: 'Z' | 'E'; text: string }> = {
  'VATEX-SA-29': {
    category: 'E',
    text: 'Financial services mentioned in Article 29 of the VAT Regulations',
  },
  'VATEX-SA-29-7': {
    category: 'E',
    text: 'Life insurance services mentioned in Article 29 of the VAT Regulations',
  },
  'VATEX-SA-30': {
    category: 'E',
    text: 'Real estate transactions mentioned in Article 30 of the VAT Regulations',
  },
  'VATEX-SA-32': { category: 'Z', text: 'Export of goods' },
  'VATEX-SA-33': { category: 'Z', text: 'Export of services' },
  'VATEX-SA-34-1': { category: 'Z', text: 'The international transport of Goods' },
  'VATEX-SA-34-2': { category: 'Z', text: 'international transport of passengers' },
  'VATEX-SA-34-3': {
    category: 'Z',
    text: 'services directly connected and incidental to a Supply of international passenger transport',
  },
  'VATEX-SA-34-4': { category: 'Z', text: 'Supply of a qualifying means of transport' },
  'VATEX-SA-34-5': {
    category: 'Z',
    text: 'Any services relating to Goods or passenger transportation, as defined in article twenty five of these Regulations',
  },
  'VATEX-SA-35': { category: 'Z', text: 'Medicines and medical equipment' },
  'VATEX-SA-36': { category: 'Z', text: 'Qualifying metals' },
  'VATEX-SA-EDU': { category: 'Z', text: 'Private education to citizen' },
  'VATEX-SA-HEA': { category: 'Z', text: 'Private healthcare to citizen' },
  'VATEX-SA-MLTRY': { category: 'Z', text: 'supply of qualified military goods' },
};
export const OUT_OF_SCOPE = 'VATEX-SA-OOS';

/** Whether a tax code of this category may carry this exemption code (or none). */
export function exemptionFits(code: string | null, category: string): boolean {
  return code === null || EXEMPTIONS[code]?.category === category;
}

/** Buyer identification kinds. The last four are people, the rest businesses. */
export const ID_SCHEMES = [
  'TIN',
  'CRN',
  'MOM',
  'MLS',
  '700',
  'SAG',
  'OTH',
  'NAT',
  'IQA',
  'GCC',
  'PAS',
] as const;
export const PERSON_SCHEMES: ReadonlySet<string> = new Set(['NAT', 'IQA', 'GCC', 'PAS', 'NID']);

/** The hash that stands before a unit's first document: base64 of the hex SHA-256 of "0". */
export const FIRST_HASH =
  'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==';

export interface Address {
  street: string | null;
  buildingNo: string | null;
  district: string | null;
  city: string | null;
  postalCode: string | null;
  countryCode: string;
}

export interface Party {
  name: string;
  vatNumber: string | null;
  id: { scheme: string; number: string } | null;
  address: Address | null;
}

export interface DocLine {
  name: string;
  /** Positive amounts, for a credit note too. */
  qty: string;
  unitPrice: string;
  net: string;
  tax: string;
  rate: string;
  category: 'S' | 'Z' | 'E' | 'O';
  exemption: { code: string; text: string } | null;
}

export interface TaxDocument {
  /** 388 invoice, 381 credit note, 383 debit note, 386 advance payment invoice. */
  type: '388' | '381' | '383' | '386';
  simplified: boolean;
  exported: boolean;
  number: string;
  uuid: string;
  /** Local date and time of issue: YYYY-MM-DD and HH:MM:SS. */
  date: string;
  time: string;
  counter: number;
  previousHash: string;
  /** Notes only: the invoice they correct, and why. */
  corrects: { number: string; reason: string } | null;
  seller: Party;
  buyer: Party | null;
  lines: DocLine[];
}

export function totals(lines: DocLine[]): { net: string; tax: string; total: string } {
  const net = round(add('0', ...lines.map((l) => l.net)), 2);
  const tax = round(add('0', ...lines.map((l) => l.tax)), 2);
  return { net, tax, total: round(add(net, tax), 2) };
}

type Node = { name: string; attrs: [string, string][]; children: (Node | string)[] };
type Child = Node | string | null;

/** Characters XML cannot carry at all are dropped. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
const text = (v: string) =>
  v
    .replace(FORBIDDEN, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r/g, '&#xD;');

function el(name: string, ...children: Child[]): Node {
  return { name, attrs: [], children: children.filter((c) => c !== null) };
}
function withAttrs(attrs: Record<string, string>, node: Node): Node {
  return { ...node, attrs: Object.entries(attrs) };
}

/** Where the stamp and the QR code go once the document is hashed (see stamp.ts). */
export const STAMP_SLOT = '<!--stamp-->';
export const QR_SLOT = '<!--qr-->';

/**
 * Written in canonical form (C14N 1.1) from the start: namespaces on the root, sorted
 * attributes, no self-closing tags. Hashing then only has to leave out the slots.
 */
function render(node: Node, depth: number): string {
  const pad = '    '.repeat(depth);
  const open = `${pad}<${node.name}${node.attrs.map(([k, v]) => ` ${k}="${v}"`).join('')}>`;
  const [only] = node.children;
  if (node.children.length === 1 && typeof only === 'string') {
    return `${open}${text(only)}</${node.name}>`;
  }
  const inner = node.children.map((c) =>
    typeof c === 'string' ? `${pad}    ${c}` : render(c, depth + 1),
  );
  return `${open}\n${inner.join('\n')}\n${pad}</${node.name}>`;
}

const amount = (name: string, value: string) => withAttrs({ currencyID: 'SAR' }, el(name, value));
const money = (name: string, value: string) => amount(name, round(value, 2));
const optional = (name: string, value: string | null) => (value ? el(name, value) : null);

function party(p: Party): Node {
  const a = p.address;
  return el(
    'cac:Party',
    p.id
      ? el(
          'cac:PartyIdentification',
          withAttrs({ schemeID: p.id.scheme }, el('cbc:ID', p.id.number)),
        )
      : null,
    a
      ? el(
          'cac:PostalAddress',
          optional('cbc:StreetName', a.street),
          optional('cbc:BuildingNumber', a.buildingNo),
          optional('cbc:CitySubdivisionName', a.district),
          optional('cbc:CityName', a.city),
          optional('cbc:PostalZone', a.postalCode),
          el('cac:Country', el('cbc:IdentificationCode', a.countryCode)),
        )
      : null,
    p.vatNumber
      ? el(
          'cac:PartyTaxScheme',
          el('cbc:CompanyID', p.vatNumber),
          el('cac:TaxScheme', el('cbc:ID', 'VAT')),
        )
      : null,
    el('cac:PartyLegalEntity', el('cbc:RegistrationName', p.name)),
  );
}

function taxCategory(
  name: string,
  l: Pick<DocLine, 'category' | 'rate'>,
  exemption: DocLine['exemption'],
): Node {
  return el(
    name,
    el('cbc:ID', l.category),
    el('cbc:Percent', round(l.rate, 2)),
    exemption ? el('cbc:TaxExemptionReasonCode', exemption.code) : null,
    exemption ? el('cbc:TaxExemptionReason', exemption.text) : null,
    el('cac:TaxScheme', el('cbc:ID', 'VAT')),
  );
}

/** Lines that share one row of the tax breakdown. */
function breakdown(lines: DocLine[]): DocLine[][] {
  const groups = new Map<string, DocLine[]>();
  for (const l of lines) {
    const key = [l.category, round(l.rate, 2), l.exemption?.code].join('|');
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  return [...groups.values()];
}

/**
 * Quantity times price has to give the line's net. A discount closes the gap; a net above that
 * (the last cent of a partial return) is written as the price itself instead.
 */
function pricing(l: DocLine): { price: string; discount: string | null } {
  const gap = sub(round(mul(l.qty, l.unitPrice), 2), l.net);
  if (compare(gap, '0') < 0) return { price: div(l.net, l.qty, 10), discount: null };
  return { price: l.unitPrice, discount: isZero(gap) ? null : gap };
}

function line(l: DocLine, index: number): Node {
  const { price, discount } = pricing(l);
  return el(
    'cac:InvoiceLine',
    el('cbc:ID', String(index + 1)),
    withAttrs({ unitCode: 'PCE' }, el('cbc:InvoicedQuantity', l.qty)),
    money('cbc:LineExtensionAmount', l.net),
    discount
      ? el(
          'cac:AllowanceCharge',
          el('cbc:ChargeIndicator', 'false'),
          el('cbc:AllowanceChargeReasonCode', '95'),
          el('cbc:AllowanceChargeReason', 'Discount'),
          money('cbc:Amount', discount),
        )
      : null,
    el(
      'cac:TaxTotal',
      money('cbc:TaxAmount', l.tax),
      money('cbc:RoundingAmount', add(l.net, l.tax)),
    ),
    el('cac:Item', el('cbc:Name', l.name), taxCategory('cac:ClassifiedTaxCategory', l, null)),
    el('cac:Price', amount('cbc:PriceAmount', price)),
  );
}

const attachment = (value: string) =>
  el(
    'cac:Attachment',
    withAttrs({ mimeCode: 'text/plain' }, el('cbc:EmbeddedDocumentBinaryObject', value)),
  );

/** The UBL 2.1 document, unsigned, with slots for the stamp and the QR code. */
export function buildXml(d: TaxDocument): string {
  const t = totals(d.lines);
  const root = withAttrs(
    {
      xmlns: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
      'xmlns:cac': 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
      'xmlns:cbc': 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
      'xmlns:ext': 'urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2',
    },
    el(
      'Invoice',
      STAMP_SLOT,
      el('cbc:ProfileID', 'reporting:1.0'),
      el('cbc:ID', d.number),
      el('cbc:UUID', d.uuid),
      el('cbc:IssueDate', d.date),
      el('cbc:IssueTime', d.time),
      // NNPNESB: 01 standard or 02 simplified, then flags. Only "export" is ever set here.
      withAttrs(
        { name: `${d.simplified ? '02' : '01'}00${d.exported ? '1' : '0'}00` },
        el('cbc:InvoiceTypeCode', d.type),
      ),
      el('cbc:DocumentCurrencyCode', 'SAR'),
      el('cbc:TaxCurrencyCode', 'SAR'),
      d.corrects
        ? el(
            'cac:BillingReference',
            el('cac:InvoiceDocumentReference', el('cbc:ID', d.corrects.number)),
          )
        : null,
      el('cac:AdditionalDocumentReference', el('cbc:ID', 'ICV'), el('cbc:UUID', String(d.counter))),
      el('cac:AdditionalDocumentReference', el('cbc:ID', 'PIH'), attachment(d.previousHash)),
      QR_SLOT,
      el(
        'cac:Signature',
        el('cbc:ID', 'urn:oasis:names:specification:ubl:signature:Invoice'),
        el('cbc:SignatureMethod', 'urn:oasis:names:specification:ubl:dsig:enveloped:xades'),
      ),
      el('cac:AccountingSupplierParty', party(d.seller)),
      el(
        'cac:AccountingCustomerParty',
        d.buyer
          ? party(d.buyer)
          : el('cac:Party', el('cac:PartyLegalEntity', el('cbc:RegistrationName', '-'))),
      ),
      el('cac:Delivery', el('cbc:ActualDeliveryDate', d.date)),
      el(
        'cac:PaymentMeans',
        // 1: not specified. The invoice does not say how it will be paid.
        el('cbc:PaymentMeansCode', '1'),
        d.corrects ? el('cbc:InstructionNote', d.corrects.reason) : null,
      ),
      el('cac:TaxTotal', money('cbc:TaxAmount', t.tax)),
      el(
        'cac:TaxTotal',
        money('cbc:TaxAmount', t.tax),
        ...breakdown(d.lines).map((group) => {
          const sum = totals(group);
          return el(
            'cac:TaxSubtotal',
            money('cbc:TaxableAmount', sum.net),
            money('cbc:TaxAmount', sum.tax),
            taxCategory('cac:TaxCategory', group[0]!, group[0]!.exemption),
          );
        }),
      ),
      el(
        'cac:LegalMonetaryTotal',
        money('cbc:LineExtensionAmount', t.net),
        money('cbc:TaxExclusiveAmount', t.net),
        money('cbc:TaxInclusiveAmount', t.total),
        money('cbc:AllowanceTotalAmount', '0'),
        money('cbc:PrepaidAmount', '0'),
        money('cbc:PayableAmount', t.total),
      ),
      ...d.lines.map(line),
    ),
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n${render(root, 0)}\n`;
}
