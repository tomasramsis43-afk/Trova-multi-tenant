import { createHash, createPublicKey, verify, X509Certificate } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { add, round, shareOfGross, splitGrossLine } from '@trova/money';
import { describe, expect, it } from 'vitest';
import { invoiceHash, qrOf, stamp } from '../src/e-invoicing/zatca/stamp.js';
import {
  buildXml,
  EXEMPTIONS,
  FIRST_HASH,
  totals,
  type DocLine,
  type Party,
  type TaxDocument,
} from '../src/e-invoicing/zatca/ubl.js';
import {
  certificateRequest,
  hexDigest,
  newPrivateKey,
  readCertificate,
} from '../src/e-invoicing/zatca/unit.js';
import { issueCertificate, requestKey } from './zatca-fake.js';

const key = newPrivateKey();
const spki = createPublicKey(key).export({ type: 'spki', format: 'der' });
const certificate = readCertificate(issueCertificate(spki));
const NOW = new Date('2026-02-03T09:10:11Z');

const address = {
  street: 'طريق الملك فهد',
  buildingNo: '1234',
  district: 'العليا',
  city: 'الرياض',
  postalCode: '12345',
  countryCode: 'SA',
};
const seller: Party = {
  name: 'شركة <الاختبار> & أولاده',
  vatNumber: '399999999900003',
  id: { scheme: 'CRN', number: '1010010000' },
  address,
};
const business: Party = {
  name: 'مؤسسة المشتري',
  vatNumber: '399999999800003',
  id: null,
  address,
};
const line = (over: Partial<DocLine> = {}): DocLine => ({
  name: 'صنف "أ"',
  qty: '3',
  unitPrice: '10',
  net: '30',
  tax: '4.5',
  rate: '15',
  category: 'S',
  exemption: null,
  ...over,
});
const doc = (over: Partial<TaxDocument> = {}): TaxDocument => ({
  type: '388',
  simplified: false,
  exported: false,
  number: 'INV-MAIN-2027-000001',
  uuid: '0b1f0a9e-3b5c-4d8e-9a55-0f7c1f3c1d11',
  date: '2026-02-03',
  time: '12:10:00',
  counter: 1,
  previousHash: FIRST_HASH,
  corrects: null,
  seller,
  buyer: business,
  lines: [line()],
  ...over,
});
const build = (over: Partial<TaxDocument> = {}) =>
  stamp(doc(over), { privateKeyPem: key, certificate }, NOW);

const zero = (code: string, over: Partial<DocLine> = {}) =>
  line({
    rate: '0',
    tax: '0',
    category: EXEMPTIONS[code]!.category,
    exemption: { code, text: EXEMPTIONS[code]!.text },
    ...over,
  });

const advanceLine = line({ name: 'دفعة مقدمة', qty: '1', unitPrice: '100', net: '100', tax: '15' });

/** Every shape the app can issue. `ZATCA_XML_DIR` saves them, to run ZATCA's own rules on them. */
const SHAPES: Record<string, Partial<TaxDocument>> = {
  standard: {},
  simplified: { simplified: true, buyer: null },
  'simplified-named': {
    simplified: true,
    buyer: { name: 'عميل', vatNumber: null, id: null, address: null },
  },
  'standard-advance': { type: '386', number: 'ADV-1', lines: [advanceLine] },
  'simplified-advance-release': {
    type: '381',
    simplified: true,
    buyer: null,
    corrects: { number: 'ADV-1', reason: 'رد الدفعة المقدمة' },
    lines: [advanceLine],
  },
  'standard-credit': { type: '381', corrects: { number: 'INV-1', reason: 'رد بضاعة' } },
  'simplified-credit': {
    type: '381',
    simplified: true,
    buyer: null,
    corrects: { number: 'INV-1', reason: 'رد' },
  },
  'standard-debit': { type: '383', corrects: { number: 'INV-1', reason: 'فرق سعر' } },
  export: {
    exported: true,
    buyer: {
      name: 'Buyer LLC',
      vatNumber: null,
      id: { scheme: 'OTH', number: 'AE100' },
      address: { ...address, countryCode: 'AE', city: 'Dubai' },
    },
    lines: [zero('VATEX-SA-32')],
  },
  mixed: {
    lines: [
      line({ qty: '3', unitPrice: '33.333333', net: '95', tax: '14.25' }),
      line({ qty: '1.5', unitPrice: '10.005', net: '15.02', tax: '2.25' }),
      // A return's last cent: the net is a little over quantity times price.
      line({ qty: '1', unitPrice: '3.333333', net: '3.34', tax: '0.5' }),
      zero('VATEX-SA-35', { net: '20', qty: '2' }),
      zero('VATEX-SA-30'),
      line({
        rate: '0',
        tax: '0',
        category: 'O',
        exemption: { code: 'VATEX-SA-OOS', text: 'رسوم حكومية محصلة نيابة عن الغير' },
      }),
    ],
  },
};

function qrFields(qr: string): Buffer[] {
  const raw = Buffer.from(qr, 'base64');
  const out: Buffer[] = [];
  for (let at = 0; at < raw.length;) {
    expect(raw[at]).toBe(out.length + 1);
    const size = raw[at + 1]!;
    out.push(raw.subarray(at + 2, at + 2 + size));
    at += 2 + size;
  }
  return out;
}

describe('ZATCA documents', () => {
  it.each(Object.entries(SHAPES))('%s: hash, signature and QR code agree', (name, over) => {
    const { xml, hash, qr } = build(over);
    const dir = process.env.ZATCA_XML_DIR;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${dir}/${name}.xml`, xml);
    }
    expect(xml).not.toMatch(/<!--|undefined|null/);
    expect(xml).toContain(`<ds:DigestValue>${hash}</ds:DigestValue>`);

    const fields = qrFields(qr);
    expect(fields).toHaveLength(over.simplified ? 9 : 8);
    expect(fields[0]!.toString()).toBe(seller.name);
    expect(fields[1]!.toString()).toBe(seller.vatNumber);
    expect(fields[2]!.toString()).toBe('2026-02-03T12:10:00');
    expect(fields[5]!.toString()).toBe(hash);
    const signature = Buffer.from(fields[6]!.toString(), 'base64');
    expect(verify('sha256', Buffer.from(hash, 'base64'), createPublicKey(key), signature)).toBe(
      true,
    );
    expect(fields[7]!.equals(spki)).toBe(true);
    expect(qrOf(xml)).toBe(qr);
  });

  it('hashes the document again to the same value once stamped', () => {
    const { xml, hash } = build();
    const again = xml
      .slice(xml.indexOf('<Invoice'))
      .trimEnd()
      .replace(/<ext:UBLExtensions>.*<\/ext:UBLExtensions>/s, '')
      .replace(/<cac:Signature>.*?<\/cac:Signature>/s, '')
      .replace(
        /<cac:AdditionalDocumentReference>\s*<cbc:ID>QR<.*?<\/cac:AdditionalDocumentReference>/s,
        '',
      );
    expect(createHash('sha256').update(again).digest('base64')).toBe(hash);
    // The text is part of the hash.
    expect(invoiceHash(buildXml(doc({ number: 'INV-2' })))).not.toBe(hash);
  });

  // The way ZATCA's own signed sample gets its digest: the element exactly as it stands in the
  // document, with the namespaces it inherits written on it.
  it('digests the signed properties the way ZATCA does', () => {
    const { xml } = build();
    const element = /<xades:SignedProperties.*?<\/xades:SignedProperties>/s
      .exec(xml)![0]
      .replace(
        '<xades:SignedProperties ',
        '<xades:SignedProperties xmlns:xades="http://uri.etsi.org/01903/v1.3.2#" ',
      )
      .replace(/<ds:(\w+)/g, '<ds:$1 xmlns:ds="http://www.w3.org/2000/09/xmldsig#"');
    const digests = [...xml.matchAll(/<ds:DigestValue>([^<]+)</g)].map((m) => m[1]);
    expect(digests[1]).toBe(hexDigest(element));
    expect(digests[2]).toBe(certificate.digest);
  });

  it('keeps awkward text as text', () => {
    const { xml } = build({ lines: [line({ name: 'a\u0000 $& <b> & \r c' })] });
    expect(xml).toContain('<cbc:Name>a $&amp; &lt;b&gt; &amp; &#xD; c</cbc:Name>');
  });

  it('cuts a very long seller name in the QR code between characters', () => {
    const { qr } = build({ seller: { ...seller, name: 'ش'.repeat(200) } });
    expect(qrFields(qr)[0]!.toString()).toBe('ش'.repeat(127));
  });

  it('makes quantity, price and discount add up to the net', () => {
    const { xml } = build(SHAPES.mixed);
    const lines = [...xml.matchAll(/<cac:InvoiceLine>.*?<\/cac:InvoiceLine>/gs)].map((m) => {
      const value = (tag: string) =>
        Number(new RegExp(`<cbc:${tag}[^>]*>([^<]+)<`).exec(m[0])?.[1] ?? 0);
      const discount = /<cac:AllowanceCharge>.*?<cbc:Amount[^>]*>([^<]+)</s.exec(m[0])?.[1];
      return [
        value('InvoicedQuantity') * value('PriceAmount') - Number(discount ?? 0),
        value('LineExtensionAmount'),
      ];
    });
    expect(lines).toHaveLength(6);
    for (const [computed, net] of lines) expect(Math.abs(computed! - net!)).toBeLessThan(0.01);
  });
});

describe('ZATCA documents of prices with the tax inside', () => {
  /** A line as the invoice stores it, and what was paid for it. */
  const sold = (qty: string, price: string, off = '0') => {
    const l = splitGrossLine(qty, price, off, '15', 'SAR');
    return { paid: l.gross, line: line({ qty, unitPrice: l.unitPrice, net: l.net, tax: l.tax }) };
  };
  const sales = [
    sold('1', '10'),
    sold('3', '10'),
    sold('1', '10', '1'),
    sold('3', '10', '0.99'),
    sold('7', '0.5'),
    sold('1.5', '46'),
  ];
  // One of three units returned: part of the line, as the credit note splits it.
  const part = shareOfGross(sales[1]!.line, '3', '0', '1', 2);
  const returned = line({ ...sales[1]!.line, qty: '1', ...part });

  const check = (lines: DocLine[], paid: string, over: Partial<TaxDocument> = {}) => {
    const { xml } = build({ lines, ...over });
    for (const [block] of xml.matchAll(/<cac:InvoiceLine>.*?<\/cac:InvoiceLine>/gs)) {
      const value = (tag: string) =>
        Number(new RegExp(`<cbc:${tag}[^>]*>([^<]+)<`).exec(block)?.[1]);
      const off = /<cac:AllowanceCharge>.*?<cbc:Amount[^>]*>([^<]+)</s.exec(block)?.[1];
      const computed = value('InvoicedQuantity') * value('PriceAmount') - Number(off ?? 0);
      expect(Math.round(computed * 100) / 100).toBe(value('LineExtensionAmount'));
    }
    const t = totals(lines);
    expect(t.net).toBe(round(add('0', ...lines.map((l) => l.net)), 2));
    expect(Number(add(t.net, t.tax))).toBe(Number(t.total));
    // BR-CO-17, with the tolerance ZATCA gives a tax worked out line by line.
    expect(Math.abs(Number(t.tax) - Number(t.net) * 0.15)).toBeLessThanOrEqual(0.01 * lines.length);
    expect(Number(t.total)).toBe(Number(paid));
    expect(xml).toContain(`<cbc:TaxInclusiveAmount currencyID="SAR">${t.total}<`);
  };

  it('adds up to what the customer paid', () => {
    check(
      sales.map((s) => s.line),
      add('0', ...sales.map((s) => s.paid)),
    );
    for (const s of sales) check([s.line], s.paid);
  });

  it('adds up on a carton line beside other lines of a standard invoice', () => {
    // 2 cartons of 12 at 100.00: the base price is rounded, the net is not worked out from it.
    const l = splitGrossLine('2', '100', '0.99', '15', 'SAR');
    const carton = line({ qty: '24', unitPrice: '7.246377', net: l.net, tax: l.tax });
    check([carton], l.gross);
    check([carton, sales[1]!.line, sales[5]!.line], add(l.gross, sales[1]!.paid, sales[5]!.paid));
  });

  it('adds up on a partial credit note', () => {
    check([returned], '10', { type: '381', corrects: { number: 'INV-1', reason: 'رد' } });
  });
});

describe('ZATCA unit', () => {
  it('asks for a certificate for its own key', () => {
    const csr = certificateRequest(
      {
        environment: 'sandbox',
        commonName: 'TROVA-1',
        serial: '1-Trova|2-1|3-abc',
        vatNumber: '399999999900003',
        organization: 'شركة',
        organizationUnit: 'Main',
        location: '1234 شارع',
        industry: 'Retail',
      },
      key,
    );
    if (process.env.ZATCA_XML_DIR) writeFileSync(`${process.env.ZATCA_XML_DIR}/csr.b64`, csr);
    expect(requestKey(csr).equals(spki)).toBe(true);
    const der = Buffer.from(
      Buffer.from(csr, 'base64')
        .toString()
        .replace(/-----[^-]+-----|\s/g, ''),
      'base64',
    ).toString('latin1');
    expect(der).toContain('TSTZATCA-Code-Signing');
    expect(der).toContain('1-Trova|2-1|3-abc');
    expect(der).toContain('1100');
  });

  it('reads a certificate', () => {
    const x509 = new X509Certificate(Buffer.from(certificate.base64, 'base64'));
    expect(certificate.issuer).toBe('CN=TEST-AUTHORITY & CO, C=SA');
    expect(certificate.serialNumber).toBe(BigInt(`0x${x509.serialNumber}`).toString());
    expect(certificate.signature[0]).toBe(0x30);
    expect(certificate.digest).toBe(hexDigest(certificate.base64));
  });

  it('writes an advance invoice as 386 and its release as a 381 naming it', () => {
    const advance = buildXml(doc(SHAPES['standard-advance']));
    expect(advance).toContain('<cbc:InvoiceTypeCode name="0100000">386</cbc:InvoiceTypeCode>');
    expect(advance).not.toContain('cac:BillingReference');
    expect(advance).toContain('<cbc:PayableAmount currencyID="SAR">115.00</cbc:PayableAmount>');
    const release = buildXml(doc(SHAPES['simplified-advance-release']));
    expect(release).toContain('<cbc:InvoiceTypeCode name="0200000">381</cbc:InvoiceTypeCode>');
    expect(release).toMatch(/cac:InvoiceDocumentReference>\s*<cbc:ID>ADV-1</);
    expect(release).toContain('<cbc:InstructionNote>رد الدفعة المقدمة</cbc:InstructionNote>');
  });
});
