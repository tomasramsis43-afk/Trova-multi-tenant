import { describe, expect, it } from 'vitest';
import { etaProblems } from '../src/e-invoicing/eta/client.js';
import {
  discountShare,
  etaDocument,
  insidePricing,
  packPricing,
  vatSubtype,
  type EtaDraft,
} from '../src/e-invoicing/eta/document.js';
import { receiverOf } from '../src/e-invoicing/eta/draft.js';
import { sumsWrong, type SentDocument } from './eta-fake.js';

const line = {
  description: 'صنف',
  itemType: 'GS1',
  itemCode: '622300000001',
  unitType: 'KGM',
  internalCode: 'A',
  rate: '14',
  subType: 'V009',
};
const address = {
  country: 'EG',
  governate: 'القاهرة',
  regionCity: 'مدينة نصر',
  street: 'شارع',
  buildingNumber: '1',
};
const draft = (lines: EtaDraft['lines']): EtaDraft => ({
  type: 'I',
  number: 'INV-1',
  issuedAt: '2026-12-22T10:00:00Z',
  activityCode: '4620',
  issuer: { id: '100200300', name: 'شركة', branchCode: '0', address },
  receiver: { type: 'P' },
  references: [],
  lines,
});

describe('the ETA document', () => {
  it('adds up in the numbers it sends, whatever the quantities and prices', () => {
    const doc = etaDocument(
      draft([
        { ...line, qty: '1.3333', unitPrice: '7.123456', discount: '0.333333' },
        { ...line, qty: '1000000', unitPrice: '9999.999999', discount: '0' },
        { ...line, qty: '3', unitPrice: '0.335', discount: '0', rate: '5', subType: 'V010' },
      ]),
    ) as unknown as SentDocument;
    expect(sumsWrong(doc)).toEqual([]);
    const decimals = JSON.stringify(doc).match(/\d+\.(\d+)/g) ?? [];
    expect(decimals.every((d) => d === '0.9' || d.split('.')[1]!.length <= 5)).toBe(true);
    expect(JSON.stringify(doc)).not.toMatch(/\de[+-]?\d/);
  });

  it('gives back the whole discount with the whole quantity', () => {
    expect(Number(discountShare('10', '3', '3'))).toBe(10);
  });

  it.each([
    ['S', '14', null, 'V009'],
    ['S', '5', null, 'V010'],
    ['O', '0', null, 'V004'],
    ['Z', '0', null, null],
    ['E', '0', 'V003', 'V003'],
  ])('names a %s tax at %s%% with %s: %s', (category, rate, etaSubtype, expected) => {
    expect(vatSubtype({ category, rate, etaSubtype })).toBe(expected);
  });
});

describe('the buyer', () => {
  const customer = {
    nameAr: 'عميل',
    vatNumber: null,
    countryCode: null,
    idScheme: null,
    idNumber: null,
    street: 'شارع',
    buildingNo: '1',
    district: 'الدقي',
    city: 'الجيزة',
    postalCode: null,
  };
  const of = (over: object, total = '100') =>
    receiverOf({ ...customer, ...over }, '100200300', total);
  const codes = (r: ReturnType<typeof of>) => r.problems.map((p) => p.code);

  it('is a business, a named or unnamed person, or a foreigner', () => {
    expect(of({ vatNumber: '311 222 333' }).receiver).toMatchObject({ type: 'B', id: '311222333' });
    expect(of({}).receiver).toEqual({ type: 'P' });
    expect(of({}, '24999.99').problems).toEqual([]);
    expect(codes(of({}, '25000'))).toEqual(['ETA_BUYER_NATIONAL_ID_MISSING']);
    expect(of({ idScheme: 'PAS', idNumber: 'A123' }).receiver).toMatchObject({
      type: 'F',
      id: 'A123',
    });
  });
  it('is held back when the record cannot be right', () => {
    expect(codes(of({ vatNumber: '12' }))).toEqual(['ETA_BUYER_NUMBER_INVALID']);
    expect(codes(of({ vatNumber: '100200300' }))).toEqual(['BUYER_IS_SELLER']);
    expect(codes(of({ countryCode: 'AE' }))).toEqual(['ETA_EXPORT_UNSUPPORTED']);
  });
});

describe('reading their errors', () => {
  it('keeps the innermost reasons and survives anything else', () => {
    expect(
      etaProblems({ code: 'A', message: 'x', details: [{ message: 'y', target: 'z' }, null] }),
    ).toEqual([{ code: 'ETA', message: 'y - z' }]);
    for (const odd of [null, undefined, 'text', [], {}, { details: 'no' }]) {
      expect(etaProblems(odd)).toEqual([]);
    }
  });
});

describe('a line sold by the pack', () => {
  it('sends the book net, whatever the factor', () => {
    for (const [qty, price, factor, net] of [
      ['21', '100', '7', '289.99'],
      ['24', '100', '12', '200.00'],
      ['1', '100', '12', '8.33'],
      ['3000000', '0.01', '3', '10000.00'],
      ['12', '10.005', '12', '10.01'],
      ['24', '100', '12', '0.00'],
    ] as const) {
      const sent = packPricing(qty, price, factor, net);
      const doc = etaDocument(draft([{ ...line, qty, ...sent }])) as unknown as SentDocument;
      expect(doc.netAmount).toBe(Number(net));
      expect(doc.invoiceLines[0]!.discount.amount).toBeGreaterThanOrEqual(0);
      expect(sumsWrong(doc)).toEqual([]);
    }
  });
});

describe('a line priced with the tax inside', () => {
  it('comes back to what was paid, by the piece or by the pack', () => {
    for (const [qty, gross, factor, net, tax] of [
      ['1', '10', '1', '8.77', '1.23'],
      ['1', '0.99', '1', '0.87', '0.12'],
      ['1.5', '10', '1', '13.16', '1.84'],
      ['3', '10', '1', '25.45', '3.56'],
      ['24', '100', '12', '175.44', '24.56'],
      ['1', '100', '12', '7.31', '1.02'],
    ] as const) {
      const sent = insidePricing(qty, gross, factor, '14', net, tax);
      const doc = etaDocument(draft([{ ...line, qty, ...sent }])) as unknown as SentDocument;
      const paid = Number(net) + Number(tax);
      expect(Math.abs(doc.totalAmount - paid)).toBeLessThanOrEqual(0.00001001);
      expect(doc.invoiceLines[0]!.discount.amount).toBeGreaterThanOrEqual(0);
      expect(sumsWrong(doc)).toEqual([]);
    }
  });
});
