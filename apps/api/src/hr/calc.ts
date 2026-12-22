import { add, compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';
import {
  EG_MARTYRS_RATE,
  daysBetween,
  earlier,
  egTaxDue,
  insuranceOn,
  insuredMonth,
  later,
  monthEnd,
  overtimeRates,
  ratesOutdated,
  type Country,
  type Scheme,
} from './rules.js';

export interface SlipFacts {
  country: Country;
  currency: string;
  month: Date;
  hireDate: Date;
  endDate: Date | null;
  wage: { basic: string; housing: string; transport: string; other: string };
  scheme: Scheme;
  insuredWage: string | null;
  raisedExemption: boolean;
  /** Days of pay lost to unpaid or part-paid leave this month. */
  leaveDaysLost: string;
  /** Egypt: this calendar year's posted months before this one. */
  yearSoFar: { income: string; days: number; withheld: string };
  /** What is due on each advance this month; on a settlement, all that is left. */
  loans: { id: string; due: string }[];
  inputs: {
    absenceDays: string;
    overtimeHours: string;
    nightHours: string;
    bonus: string;
    penalty: string;
    insuranceDue: boolean | null;
  };
  settlement: { endOfService: string; leaveDays: string } | null;
}

export type Side = 'earning' | 'deduction' | 'employer';
export type ItemKind =
  | 'basic'
  | 'housing'
  | 'transport'
  | 'other'
  | 'overtime'
  | 'overtime_night'
  | 'bonus'
  | 'leave_cash'
  | 'end_of_service'
  | 'absence'
  | 'leave_unpaid'
  | 'insurance'
  | 'tax'
  | 'martyrs_fund'
  | 'penalty'
  | 'loan'
  | 'insurance_employer';

export interface SlipItem {
  side: Side;
  kind: ItemKind;
  amount: string;
  quantity: string | null;
  loanId: string | null;
}

export type Warning =
  /** Penalties and advances take more than half of the wage. */
  | 'DEDUCTIONS_OVER_HALF'
  /** Advance installments above a tenth of the wage need the employee's written consent. */
  | 'LOANS_OVER_TENTH'
  | 'LOAN_NOT_COVERED'
  | 'NEGATIVE_NET'
  | 'RATES_OUTDATED';

export interface SlipResult {
  items: SlipItem[];
  gross: string;
  deductions: string;
  net: string;
  employerCost: string;
  taxable: string;
  taxDays: number;
  warnings: Warning[];
}

/** One person's month. Everything the law decides comes from rules.ts. */
export function calculateSlip(f: SlipFacts): SlipResult {
  const money = (v: string) => roundToCurrency(v, f.currency);
  const items: SlipItem[] = [];
  const put = (
    side: Side,
    kind: ItemKind,
    amount: string,
    quantity: string | null = null,
    loanId: string | null = null,
  ): string => {
    const value = money(amount);
    if (!isZero(value)) items.push({ side, kind, amount: value, quantity, loanId });
    return value;
  };

  const first = later(f.month, f.hireDate);
  const last = f.endDate ? earlier(monthEnd(f.month), f.endDate) : monthEnd(f.month);
  const worked = Math.max(0, daysBetween(first, last));
  const inMonth = daysBetween(f.month, monthEnd(f.month));
  const share = (v: string) =>
    worked === inMonth ? v : div(mul(v, String(worked)), String(inMonth), 10);

  const { basic, housing, transport, other } = f.wage;
  const wage = add(basic, housing, transport, other);
  const earned = add(
    put('earning', 'basic', share(basic)),
    put('earning', 'housing', share(housing)),
    put('earning', 'transport', share(transport)),
    put('earning', 'other', share(other)),
  );

  const rate = overtimeRates(f.country, wage, basic);
  const extra = add(
    put('earning', 'overtime', mul(rate.day, f.inputs.overtimeHours), f.inputs.overtimeHours),
    put('earning', 'overtime_night', mul(rate.night, f.inputs.nightHours), f.inputs.nightHours),
    put('earning', 'bonus', f.inputs.bonus),
  );
  const daily = div(wage, '30', 10);
  let leaving = '0';
  if (f.settlement) {
    leaving = add(
      put('earning', 'leave_cash', mul(daily, f.settlement.leaveDays), f.settlement.leaveDays),
      put('earning', 'end_of_service', f.settlement.endOfService),
    );
  }

  // A day costs a thirtieth of the wage, but missing every day of a month costs exactly the month.
  let unearned = earned;
  const lose = (kind: 'absence' | 'leave_unpaid', days: string, all: boolean) => {
    const price = all ? unearned : mul(daily, days);
    const value = compare(price, unearned) > 0 ? unearned : price;
    unearned = sub(unearned, put('deduction', kind, value, days));
  };
  const missed = add(f.leaveDaysLost, f.inputs.absenceDays);
  const allMissed = worked > 0 && compare(missed, String(worked)) >= 0;
  lose('leave_unpaid', f.leaveDaysLost, allMissed && isZero(f.inputs.absenceDays));
  lose('absence', f.inputs.absenceDays, allMissed);
  const paidWork = add(unearned, extra);

  const warnings: Warning[] = [];
  let ownInsurance = '0';
  const insured = f.inputs.insuranceDue ?? insuredMonth(f.country, f.month, f.hireDate, f.endDate);
  if (insured && worked > 0) {
    const base = f.insuredWage ?? (f.country === 'SA' ? add(basic, housing) : wage);
    const ins = insuranceOn(f.scheme, base, f.month);
    if (ins) {
      ownInsurance = put('deduction', 'insurance', ins.employee);
      put('employer', 'insurance_employer', ins.employer);
      if (ratesOutdated(f.scheme, f.month)) warnings.push('RATES_OUTDATED');
    }
  }

  let taxable = '0';
  let taxDays = 0;
  if (f.country === 'EG') {
    const less = sub(paidWork, ownInsurance);
    taxable = compare(less, '0') > 0 ? less : '0';
    taxDays = worked === inMonth ? 30 : Math.min(30, worked);
    put(
      'deduction',
      'tax',
      egTaxDue({
        income: add(f.yearSoFar.income, taxable),
        days: f.yearSoFar.days + taxDays,
        withheld: f.yearSoFar.withheld,
        raisedExemption: f.raisedExemption,
      }),
    );
    put('deduction', 'martyrs_fund', mul(paidWork, EG_MARTYRS_RATE));
  }
  const penalty = put('deduction', 'penalty', f.inputs.penalty);

  const sum = (side: Side) =>
    add('0', ...items.filter((i) => i.side === side).map((i) => i.amount));
  const gross = sum('earning');
  // Advances are taken last and only from what is there: the rest waits for the next month.
  let left = sub(gross, sum('deduction'));
  let repaid = '0';
  for (const l of f.loans) {
    const take = compare(l.due, left) > 0 ? left : l.due;
    if (compare(take, l.due) < 0 && !warnings.includes('LOAN_NOT_COVERED')) {
      warnings.push('LOAN_NOT_COVERED');
    }
    if (compare(take, '0') <= 0) continue;
    const value = put('deduction', 'loan', take, null, l.id);
    left = sub(left, value);
    repaid = add(repaid, value);
  }
  const deductions = sum('deduction');
  const net = sub(gross, deductions);
  if (!f.settlement) {
    if (compare(mul(add(penalty, repaid), '2'), add(paidWork, leaving)) > 0) {
      warnings.push('DEDUCTIONS_OVER_HALF');
    }
    if (compare(mul(repaid, '10'), wage) > 0) warnings.push('LOANS_OVER_TENTH');
  }
  if (compare(net, '0') < 0) warnings.push('NEGATIVE_NET');
  return {
    items,
    gross,
    deductions,
    net,
    employerCost: sum('employer'),
    taxable: money(taxable),
    taxDays,
    warnings,
  };
}
