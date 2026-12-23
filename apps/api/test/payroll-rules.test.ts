import { describe, expect, it } from 'vitest';
import { toDate } from '../src/accounting/dates.js';
import { calculateSlip, type SlipFacts } from '../src/hr/calc.js';
import {
  daysLost,
  egAnnualTax,
  endOfService,
  endOfServiceAccrual,
  insuranceOn,
  insuredMonth,
  leaveBalance,
  overtimeRates,
  serviceYears,
} from '../src/hr/rules.js';

const d = toDate;
const n = (v: string) => Number(v);

describe('social insurance', () => {
  it('uses the rate of the month and keeps the wage inside the limits', () => {
    const own = (scheme: Parameters<typeof insuranceOn>[0], wage: string, month: string) => {
      const i = insuranceOn(scheme, wage, d(month))!;
      return [n(i.base), n(i.employee), n(i.employer)];
    };
    expect(own('sa_old', '10000', '2027-01-01')).toEqual([10000, 975, 1175]);
    expect(own('sa_new', '10000', '2026-06-01')).toEqual([10000, 1025, 1225]);
    expect(own('sa_new', '10000', '2026-07-01')).toEqual([10000, 1075, 1275]);
    expect(own('sa_expat', '10000', '2027-01-01')).toEqual([10000, 0, 200]);
    expect(own('sa_old', '60000', '2027-01-01')[0]).toBe(45000);
    expect(own('sa_old', '1000', '2027-01-01')[0]).toBe(1500);
    expect(own('eg', '10000', '2026-12-01')).toEqual([10000, 1100, 1875]);
    expect(own('eg', '10000', '2027-01-01')).toEqual([10000, 1150, 1925]);
    expect(own('eg', '20000', '2026-12-01')[0]).toBe(16700);
    expect(insuranceOn('none', '10000', d('2027-01-01'))).toBeNull();
  });

  it('treats the month someone joins or leaves in by the rule of the country', () => {
    const m = d('2027-03-01');
    expect(insuredMonth('EG', m, d('2027-03-02'), null)).toBe(false);
    expect(insuredMonth('EG', m, d('2027-03-01'), d('2027-03-10'))).toBe(true);
    expect(insuredMonth('SA', m, d('2027-03-20'), null)).toBe(true);
    expect(insuredMonth('SA', m, d('2026-01-01'), d('2027-03-30'))).toBe(false);
    expect(insuredMonth('SA', m, d('2026-01-01'), d('2027-03-31'))).toBe(true);
    // Joining and leaving in one month still owes the whole month.
    expect(insuredMonth('SA', m, d('2027-03-01'), d('2027-03-10'))).toBe(true);
    expect(insuredMonth('SA', m, d('2027-03-05'), d('2027-03-10'))).toBe(true);
  });
});

describe('Egyptian salary tax', () => {
  it.each([
    ['40000', 0],
    ['55000', 1500],
    ['70000', 3750],
    ['200000', 29750],
    ['400000', 74750],
    ['600000', 124750],
    // From here the lowest bands fall away one after the other.
    ['600010', 40000 * 0.1 + 15000 * 0.1 + 2250 + 26000 + 45000 + 50002.5],
    ['1000000', 240000],
    ['1300000', 327500],
  ])('on %s a year is %d', (income, tax) => {
    expect(n(egAnnualTax(income))).toBeCloseTo(tax, 6);
  });
});

describe('end of service', () => {
  it('builds an Egyptian fixed-term award up month by month, with no jump at five years', () => {
    const month = (m: string) =>
      n(
        endOfServiceAccrual({
          country: 'EG',
          contractType: 'fixed',
          hireDate: d('2022-01-10'),
          month: d(m),
          wage: '10000',
        }),
      );
    for (const m of ['2026-12-01', '2027-01-01', '2027-02-01']) {
      expect(month(m)).toBeGreaterThan(700);
      expect(month(m)).toBeLessThan(950);
    }
  });
  const eos = (reason: Parameters<typeof endOfService>[0]['reason'], from: string, over = {}) =>
    n(
      endOfService({
        country: 'SA',
        reason,
        contractType: 'open',
        hireDate: d(from),
        endDate: d('2026-12-31'),
        wage: '6000',
        ...over,
      }),
    );
  it('is half a month then a month a year in Saudi Arabia, less on resignation', () => {
    expect(n(serviceYears(d('2020-01-01'), d('2026-12-31')))).toBe(7);
    expect(eos('employer', '2020-01-01')).toBe(6000 * 4.5);
    expect(eos('resignation', '2020-01-01')).toBe(6000 * 3);
    expect(eos('resignation', '2023-01-01')).toBe(4000);
    expect(eos('resignation', '2025-06-01')).toBe(0);
    expect(eos('resignation', '2016-01-01')).toBe(6000 * 8.5);
    expect(eos('for_cause', '2016-01-01')).toBe(0);
  });
  it('is a month a year in Egypt, only for a fixed contract past five years', () => {
    const eg = { country: 'EG', contractType: 'fixed' };
    expect(eos('contract_end', '2021-01-01', eg)).toBe(36000);
    expect(eos('contract_end', '2023-01-01', eg)).toBe(0);
    expect(eos('resignation', '2016-01-01', eg)).toBe(0);
    expect(eos('employer', '2016-01-01', { country: 'EG' })).toBe(0);
  });
});

describe('leave', () => {
  const facts = {
    country: 'SA' as const,
    hireDate: d('2020-01-01'),
    birthDate: null,
    annualLeaveDays: null,
    openingLeaveDays: '0',
    openingLeaveDate: null,
  };
  it('builds up day by day at the rate of the length of service', () => {
    expect(n(leaveBalance(facts, [], d('2024-12-31')))).toBe(105);
    expect(n(leaveBalance(facts, [], d('2025-12-31')))).toBe(135);
    const eg = { ...facts, country: 'EG' as const };
    expect(n(leaveBalance(eg, [], d('2021-12-31')))).toBe(36);
    const old = { ...eg, birthDate: d('1965-05-05') };
    expect(n(leaveBalance(old, [], d('2021-12-31')))).toBe(60);
  });
  it('starts from the balance brought in and takes off what was used since', () => {
    const e = { ...facts, openingLeaveDays: '12.5', openingLeaveDate: d('2025-12-31') };
    const taken = [
      { startDate: d('2025-06-01'), days: '9' },
      { startDate: d('2026-02-01'), days: '10' },
    ];
    expect(n(leaveBalance(e, taken, d('2026-12-31')))).toBe(32.5);
  });
  it('loses pay on unpaid days and by the steps of Saudi sick leave', () => {
    const span = (type: 'unpaid' | 'sick', from: string, to: string, pay: number | null) => ({
      type,
      startDate: d(from),
      endDate: d(to),
      payPercent: pay,
    });
    const march = [d('2027-03-01'), d('2027-03-31')] as const;
    expect(daysLost([span('unpaid', '2027-02-20', '2027-03-04', 0)], ...march)).toBe('4.00');
    // 28 days in February leave two at full pay in March, then a quarter off 29 days.
    expect(daysLost([span('sick', '2027-02-01', '2027-03-31', null)], ...march)).toBe('7.25');
    // Day 91 on is unpaid: 1 January + 90 = 1 April.
    const april = [d('2027-04-01'), d('2027-04-30')] as const;
    expect(daysLost([span('sick', '2027-01-01', '2027-04-10', null)], ...april)).toBe('10.00');
  });
});

describe('a payslip', () => {
  const facts = (over: Partial<SlipFacts> = {}): SlipFacts => ({
    country: 'SA',
    currency: 'SAR',
    month: d('2027-03-01'),
    hireDate: d('2020-01-01'),
    endDate: null,
    wage: { basic: '6000', housing: '1500', transport: '500', other: '0' },
    scheme: 'sa_old',
    insuredWage: null,
    raisedExemption: false,
    leaveDaysLost: '0',
    yearSoFar: { income: '0', days: 0, withheld: '0' },
    loans: [],
    settlement: null,
    ...over,
    inputs: {
      absenceDays: '0',
      overtimeHours: '0',
      nightHours: '0',
      bonus: '0',
      penalty: '0',
      insuranceDue: null,
      ...over.inputs,
    },
  });
  const inputs = (v: object) => ({ inputs: v as SlipFacts['inputs'] });
  const item = (r: ReturnType<typeof calculateSlip>, kind: string) =>
    n(r.items.find((i) => i.kind === kind)?.amount ?? '0');

  it('insures basic and housing in Saudi Arabia', () => {
    const r = calculateSlip(facts());
    expect([n(r.gross), n(r.net), n(r.employerCost)]).toEqual([8000, 7268.75, 881.25]);
    expect(r.warnings).toEqual([]);
  });

  it('pays part of a month by its days and overtime by the law', () => {
    const r = calculateSlip(facts({ hireDate: d('2027-03-17') }));
    expect(n(r.gross)).toBeCloseTo((8000 * 15) / 31, 1);
    const o = calculateSlip(facts(inputs({ overtimeHours: '10' })));
    expect(item(o, 'overtime')).toBe(458.33);
    expect(n(overtimeRates('EG', '2400', '2400').night)).toBe(17);
  });

  it('costs exactly the month when every day of it was missed', () => {
    for (const month of ['2027-02-01', '2027-03-01']) {
      const days = month === '2027-02-01' ? '28' : '31';
      const r = calculateSlip(
        facts({ month: d(month), scheme: 'none', ...inputs({ absenceDays: days }) }),
      );
      expect(item(r, 'absence')).toBe(8000);
      expect(n(r.net)).toBe(0);
    }
  });

  it('takes an advance only from what is left, and says so', () => {
    const r = calculateSlip(
      facts({
        loans: [
          { id: 'a', due: '5000' },
          { id: 'b', due: '5000' },
        ],
      }),
    );
    expect(n(r.net)).toBe(0);
    expect(r.items.filter((i) => i.kind === 'loan').map((i) => n(i.amount))).toEqual([
      5000, 2268.75,
    ]);
    expect(r.warnings).toEqual(
      expect.arrayContaining(['LOAN_NOT_COVERED', 'DEDUCTIONS_OVER_HALF', 'LOANS_OVER_TENTH']),
    );
    expect(calculateSlip(facts(inputs({ penalty: '9000' }))).warnings).toContain('NEGATIVE_NET');
  });

  it('withholds the exact tax of the year in Egypt, however the months differ', () => {
    let so = { income: '0', days: 0, withheld: '0' };
    let withheld = 0;
    for (let m = 0; m < 12; m++) {
      const r = calculateSlip(
        facts({
          country: 'EG',
          currency: 'EGP',
          scheme: 'none',
          month: new Date(Date.UTC(2027, m, 1)),
          wage: { basic: '20000', housing: '0', transport: '0', other: '0' },
          yearSoFar: so,
          // A big bonus in June alone is spread over the year by the end of it.
          ...inputs({ bonus: m === 5 ? '60000' : '0' }),
        }),
      );
      withheld += item(r, 'tax');
      expect(item(r, 'martyrs_fund')).toBe(m === 5 ? 40 : 10);
      so = {
        income: String(n(so.income) + n(r.taxable)),
        days: so.days + r.taxDays,
        withheld: withheld.toFixed(2),
      };
    }
    // 300,000 less the 20,000 exemption.
    expect(withheld).toBeCloseTo(29750 + 80000 * 0.225, 1);
  });

  it('leaves the award and the leave paid out at the end untaxed in Egypt', () => {
    const base = { country: 'EG', currency: 'EGP', scheme: 'none' } as const;
    const plain = calculateSlip(facts({ ...base, endDate: d('2027-03-31') }));
    const r = calculateSlip(
      facts({
        ...base,
        endDate: d('2027-03-31'),
        settlement: { endOfService: '50000', leaveDays: '15' },
      }),
    );
    expect(item(r, 'leave_cash')).toBe(4000);
    expect(r.taxable).toBe(plain.taxable);
    expect(n(r.net) - n(plain.net)).toBeCloseTo(54000, 2);
  });
});
