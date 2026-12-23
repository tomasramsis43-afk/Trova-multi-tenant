import { describe, expect, it } from 'vitest';
import { code, date, decimal, text } from '../src/imports/normalize.js';

describe('decimal', () => {
  it.each([
    ['1,234.50', '1234.5'],
    ['١٬٢٣٤٫٥', '1234.5'],
    [' 007 ', '7'],
    ['0.00', '0'],
    ['-0', '0'],
    ['-12.30', '-12.3'],
    ['5.', '5'],
    ['1,000,000', '1000000'],
  ])('%s is %s', (input, out) => expect(decimal(input)).toBe(out));

  it.each(['12,5', '1,23,4', 'abc', '1.2.3', '1e5', '10 SAR', '(5)'])('%s is not a number', (v) =>
    expect(decimal(v)).toBeUndefined(),
  );

  it('tells an empty cell from a zero', () => {
    expect(decimal('  ')).toBeNull();
    expect(decimal(undefined)).toBeNull();
  });
});

describe('date', () => {
  it.each([
    ['2027-01-05', '2027-01-05'],
    ['5/1/2027', '2027-01-05'],
    ['٠٥/٠١/٢٠٢٧', '2027-01-05'],
    ['2027/1/5', '2027-01-05'],
  ])('%s is %s', (input, out) => expect(date(input)).toBe(out));
  it('refuses a day that does not exist', () => expect(date('31/02/2027')).toBeUndefined());
});

it('drops invisible marks and extra spaces', () => {
  expect(text('\u200f  شركة \u00a0 النور\u200e ')).toBe('شركة النور');
  expect(code('\ufeffA-٠١')).toBe('A-01');
});

it('drops zeros after the last decimal only', () => {
  expect(decimal(`1.${'0'.repeat(500)}1${'0'.repeat(400)}`)).toBe(`1.${'0'.repeat(500)}1`);
  expect(decimal(`7.${'0'.repeat(900)}`)).toBe('7');
});
