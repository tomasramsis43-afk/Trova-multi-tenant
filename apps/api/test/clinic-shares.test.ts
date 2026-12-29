import { describe, expect, it } from 'vitest';
import { baseOf, ruleFor, shareOf, type BilledRow, type Rule } from '../src/clinic/shares.js';

const row = (over: Partial<BilledRow> = {}): BilledRow => ({
  id: 'a',
  amount: '115',
  whole: '115',
  total: '115',
  net: '100',
  credited: '0',
  paid: '115',
  dead: false,
  ...over,
});
const rule = (over: Partial<Rule> = {}): Rule => ({
  kind: 'visit',
  role: null,
  testId: null,
  procedureId: null,
  mode: 'percent',
  value: '50',
  basis: 'collected',
  from: '2026-01-01',
  createdAt: 1,
  ...over,
});

describe('the base of a billed line', () => {
  it('is before tax, and what was collected of it', () => {
    expect(baseOf(row(), 'collected', 'SAR')).toBe('100.00');
    expect(baseOf(row({ paid: '0' }), 'collected', 'SAR')).toBe('0.00');
    expect(baseOf(row({ paid: '0' }), 'billed', 'SAR')).toBe('100.00');
    expect(baseOf(row({ paid: '57.5' }), 'collected', 'SAR')).toBe('50.00');
  });

  it('takes off a credit note and is nothing on a dead invoice', () => {
    expect(baseOf(row({ credited: '23', paid: '92' }), 'collected', 'SAR')).toBe('80.00');
    expect(baseOf(row({ credited: '23' }), 'billed', 'SAR')).toBe('80.00');
    expect(baseOf(row({ credited: '115', dead: true }), 'billed', 'SAR')).toBe('0.00');
  });

  it("is the line's own part of a shared invoice", () => {
    expect(baseOf(row({ amount: '23', whole: '23' }), 'collected', 'SAR')).toBe('20.00');
  });
});

describe('the share of a service', () => {
  const patient = row({ id: 'p', amount: '23', total: '23', net: '20', paid: '23' });
  const insurer = row({ id: 'i', amount: '92', total: '92', net: '80', paid: '0' });

  it('takes a percent of each line, rounded', () => {
    expect(shareOf([row({ net: '99.99' })], rule(), 'SAR')[0]!.amount).toBe('50.00');
    expect(shareOf([patient, insurer], rule(), 'SAR').map((s) => s.amount)).toEqual([
      '10.00',
      '0.00',
    ]);
  });

  it('earns a fixed sum as far as the whole price came in', () => {
    const fixed = rule({ mode: 'fixed', value: '50' });
    expect(shareOf([patient, insurer], fixed, 'SAR').map((s) => s.amount)).toEqual([
      '10.00',
      '0.00',
    ]);
    const both = shareOf([patient, { ...insurer, paid: '92' }], fixed, 'SAR');
    expect(both.map((s) => s.amount)).toEqual(['10.00', '40.00']);
  });

  it('counts a claim sent again once, and never pays above the base', () => {
    const fixed = rule({ mode: 'fixed', value: '50', basis: 'billed' });
    const rejected = { ...insurer, id: 'old', credited: '92', dead: true };
    const sent = shareOf([patient, rejected, insurer], fixed, 'SAR');
    expect(sent.map((s) => s.amount)).toEqual(['10.00', '0.00', '40.00']);
    expect(shareOf([row()], rule({ mode: 'fixed', value: '500' }), 'SAR')[0]!.amount).toBe(
      '100.00',
    );
  });
});

describe('the rule of a service', () => {
  const service = {
    kind: 'lab',
    role: null,
    testId: 'cbc',
    procedureId: null,
    day: '2026-03-10',
  };
  const lab = (over: Partial<Rule> = {}) => rule({ kind: 'lab', ...over });

  it('is the newest one effective on the day of service', () => {
    const rules = [
      lab({ value: '10' }),
      lab({ value: '20', from: '2026-03-10' }),
      lab({ value: '30', from: '2026-03-11' }),
    ];
    expect(ruleFor(rules, service)?.value).toBe('20');
    expect(ruleFor(rules, { ...service, day: '2025-12-31' })).toBeNull();
    expect(ruleFor(rules, { ...service, kind: 'imaging' })).toBeNull();
  });

  it('prefers the named service until its rule is ended; an ended kind pays nothing', () => {
    const named = lab({ testId: 'cbc', value: '40' });
    expect(ruleFor([lab({ from: '2026-02-01' }), named], service)?.value).toBe('40');
    const ended = lab({ testId: 'cbc', mode: 'none', from: '2026-03-01' });
    expect(ruleFor([lab({ value: '10' }), named, ended], service)?.value).toBe('10');
    expect(ruleFor([lab(), lab({ mode: 'none', from: '2026-03-01' })], service)).toBeNull();
  });
});
