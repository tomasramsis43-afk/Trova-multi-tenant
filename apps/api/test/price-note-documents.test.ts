import { describe, expect, it } from 'vitest';
import { etaDocument, type EtaDraft } from '../src/e-invoicing/eta/document.js';
import { buildXml, totals, type TaxDocument } from '../src/e-invoicing/zatca/ubl.js';
import { documentQuantity, priceShare } from '../src/sales/price-note.js';
import { sumsWrong, type SentDocument } from './eta-fake.js';

// A reduction of 33.33 before tax on a line of 3 at 33.33.
const share = priceShare({
  invoiceLineNo: 1,
  amount: '33.33',
  inclusive: false,
  line: { net: '99.99', tax: '15' },
  left: { net: '99.99', tax: '15' },
  scale: 2,
});
const line = documentQuantity('0', share.net, '33.333333');

describe('the e-invoice line of a price-only note', () => {
  it('is one unit at the amount taken off', () => {
    expect(line).toEqual({ qty: '1', unitPrice: '33.33' });
    expect(share).toEqual({ net: '33.33', tax: '5.00' });
    // A return of goods keeps the sale's own quantity and price.
    expect(documentQuantity('2', '66.66', '33.33')).toEqual({ qty: '2', unitPrice: '33.33' });
  });

  it('reads so in a ZATCA credit note, with no discount', () => {
    const doc: TaxDocument = {
      type: '381',
      simplified: true,
      exported: false,
      number: 'CRN-1',
      uuid: '8e6000cf-1a98-4174-b3e7-b5d5954bc10d',
      date: '2026-12-22',
      time: '10:00:00',
      counter: 2,
      previousHash: 'x',
      corrects: { number: 'INV-1', reason: 'تخفيض سعر' },
      seller: { name: 'شركة', vatNumber: '399999999900003', id: null, address: null },
      buyer: null,
      lines: [
        {
          name: 'صنف',
          ...line,
          ...share,
          rate: '15',
          category: 'S',
          exemption: null,
        },
      ],
    };
    const xml = buildXml(doc);
    expect(xml).toMatch(/<cbc:InvoicedQuantity unitCode="PCE">1(\.0+)?</);
    expect(xml).toMatch(/<cbc:PriceAmount currencyID="SAR">33.33</);
    expect(xml).not.toContain('AllowanceCharge');
    expect(totals(doc.lines)).toEqual({ net: '33.33', tax: '5.00', total: '38.33' });
  });

  it('adds up in an ETA credit note', () => {
    const draft: EtaDraft = {
      type: 'C',
      number: 'CRN-1',
      issuedAt: '2026-12-22T10:00:00Z',
      activityCode: '4620',
      issuer: {
        id: '100200300',
        name: 'شركة',
        branchCode: '0',
        address: {
          country: 'EG',
          governate: 'القاهرة',
          regionCity: 'مدينة نصر',
          street: 'شارع',
          buildingNumber: '1',
        },
      },
      receiver: { type: 'P' },
      references: [],
      lines: [
        {
          description: 'صنف',
          itemType: 'GS1',
          itemCode: '622300000001',
          unitType: 'EA',
          internalCode: 'A',
          ...line,
          discount: '0',
          rate: '14',
          subType: 'V009',
        },
      ],
    };
    const sent = etaDocument(draft) as unknown as SentDocument;
    expect(sumsWrong(sent)).toEqual([]);
    expect(sent.invoiceLines[0]).toMatchObject({ quantity: 1, netTotal: 33.33 });
  });
});
