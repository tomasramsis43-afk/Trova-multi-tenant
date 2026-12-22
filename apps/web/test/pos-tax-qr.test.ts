import { describe, expect, it } from 'vitest';
import { taxQrText } from '../lib/pos/tax-qr';

describe('the tax code on a receipt', () => {
  it('holds the five fields, each with its tag and byte length', () => {
    const text = taxQrText({
      seller: 'متجر',
      vatNumber: '300000000000003',
      at: '2026-12-01T10:00:00.000Z',
      total: '115.00',
      tax: '15.00',
    });
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const fields: [number, string][] = [];
    for (let i = 0; i < bytes.length; i += 2 + bytes[i + 1]!) {
      const value = bytes.slice(i + 2, i + 2 + bytes[i + 1]!);
      fields.push([bytes[i]!, new TextDecoder().decode(value)]);
    }
    expect(fields).toEqual([
      [1, 'متجر'],
      [2, '300000000000003'],
      [3, '2026-12-01T10:00:00.000Z'],
      [4, '115.00'],
      [5, '15.00'],
    ]);
  });
});
