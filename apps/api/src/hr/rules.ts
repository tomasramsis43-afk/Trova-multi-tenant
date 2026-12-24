import { add, compare, div, mul, round, sub } from '@trova/money';
import { addDays, fmt } from '../accounting/dates.js';

// What the law of each country fixes, as of December 2026 (docs/PAYROLL_RULES.md has the sources).
// Every rate carries the day it starts, so an old month keeps the rate it had.

export type Country = 'SA' | 'EG';
export type Scheme = 'none' | 'sa_old' | 'sa_new' | 'sa_expat' | 'eg';
export type EndReasonKey =
  | 'resignation'
  | 'employer'
  | 'contract_end'
  | 'force_majeure'
  | 'for_cause'
  | 'retirement'
  | 'death';
export type LeaveTypeKey = 'annual' | 'sick' | 'maternity' | 'other_paid' | 'unpaid';

const DAY = 86_400_000;
/** Whole days from `a` up to and including `b`. */
export const daysBetween = (a: Date, b: Date): number =>
  Math.round((b.getTime() - a.getTime()) / DAY) + 1;
export const monthEnd = (month: Date): Date =>
  new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0));
export const later = (a: Date, b: Date): Date => (a > b ? a : b);
export const earlier = (a: Date, b: Date): Date => (a < b ? a : b);
const addYears = (d: Date, n: number): Date =>
  new Date(Date.UTC(d.getUTCFullYear() + n, d.getUTCMonth(), d.getUTCDate()));

function since<T extends { from: string }>(table: readonly T[], day: string): T {
  let found = table[0]!;
  for (const row of table) if (row.from <= day) found = row;
  return found;
}

// ---------- social insurance ----------

interface InsuranceRate {
  from: string;
  employee: string;
  employer: string;
  min: string;
  max: string;
}

const SA_LIMITS = { min: '1500', max: '45000' };
const INSURANCE: Record<Exclude<Scheme, 'none'>, readonly InsuranceRate[]> = {
  // Annuities 9% + 9%, SANED 0.75% + 0.75%, occupational hazards 2% on the employer.
  sa_old: [{ from: '2022-01-01', employee: '0.0975', employer: '0.1175', ...SA_LIMITS }],
  // First registered after 3 July 2024: annuities rise by half a point a side each July to 11%.
  sa_new: [
    { from: '2024-07-03', employee: '0.0975', employer: '0.1175', ...SA_LIMITS },
    { from: '2025-07-01', employee: '0.1025', employer: '0.1225', ...SA_LIMITS },
    { from: '2026-07-01', employee: '0.1075', employer: '0.1275', ...SA_LIMITS },
    { from: '2027-07-01', employee: '0.1125', employer: '0.1325', ...SA_LIMITS },
    { from: '2028-07-01', employee: '0.1175', employer: '0.1375', ...SA_LIMITS },
  ],
  sa_expat: [{ from: '2022-01-01', employee: '0', employer: '0.02', min: '400', max: '45000' }],
  // Law 148 of 2019: 11% + 18.75%; old age rises by one point, half a side, in January 2027.
  eg: [
    { from: '2025-01-01', employee: '0.11', employer: '0.1875', min: '2300', max: '14500' },
    { from: '2026-01-01', employee: '0.11', employer: '0.1875', min: '2700', max: '16700' },
    { from: '2027-01-01', employee: '0.115', employer: '0.1925', min: '3200', max: '19300' },
  ],
};
/** Egypt changes its wage limits every January: past this month we would be guessing. */
const EG_KNOWN_UNTIL = '2027-12';

export const ratesOutdated = (scheme: Scheme, month: Date): boolean =>
  scheme === 'eg' && fmt(month).slice(0, 7) > EG_KNOWN_UNTIL;

export function insuranceOn(scheme: Scheme, wage: string, month: Date) {
  if (scheme === 'none') return null;
  const r = since(INSURANCE[scheme], fmt(month));
  const base = compare(wage, r.min) < 0 ? r.min : compare(wage, r.max) > 0 ? r.max : wage;
  return { base, employee: mul(base, r.employee), employer: mul(base, r.employer) };
}

/**
 * Whether a month someone works only part of is insured. Egypt: a joining month counts only when
 * whole and a leaving month always (regulation 2437 of 2021, art. 70). Saudi Arabia: the joining
 * month counts in full, even when the person also leaves in it, and any other leaving month only
 * when whole (registration and contributions regulation, art. 21).
 */
export function insuredMonth(
  country: Country,
  month: Date,
  hireDate: Date,
  endDate: Date | null,
): boolean {
  const left = endDate !== null && endDate < monthEnd(month);
  return country === 'EG' ? hireDate <= month : hireDate >= month || !left;
}

// ---------- Egyptian salary tax (law 91 of 2005 as amended by law 7 of 2024) ----------

const TAX_BANDS: readonly [string | null, string][] = [
  ['40000', '0'],
  ['55000', '0.10'],
  ['70000', '0.15'],
  ['200000', '0.20'],
  ['400000', '0.225'],
  ['1200000', '0.25'],
  [null, '0.275'],
];
/** Above each of these the lowest band still in use falls away. */
const BANDS_FALL_AT = ['600000', '700000', '800000', '900000', '1200000'];
const EXEMPTION = '20000';
const RAISED_EXEMPTION = '30000';

/** Tax on a year's net income, after the exemption. */
export function egAnnualTax(income: string): string {
  if (compare(income, '0') <= 0) return '0';
  const net = mul(round(div(income, '10', 12), 0, 'down'), '10');
  const first = BANDS_FALL_AT.filter((at) => compare(net, at) > 0).length;
  let tax = '0';
  let from = '0';
  for (const [to, rate] of TAX_BANDS.slice(first)) {
    const upTo = to !== null && compare(net, to) > 0 ? to : net;
    if (compare(upTo, from) > 0) tax = add(tax, mul(sub(upTo, from), rate));
    if (to === null || compare(net, to) <= 0) break;
    from = to;
  }
  return tax;
}

/**
 * The tax authority's cumulative method: this year's income so far is blown up to 360 days, taxed,
 * and scaled back; what earlier months withheld comes off. Negative when too much was withheld.
 */
export function egTaxDue(input: {
  income: string;
  days: number;
  withheld: string;
  raisedExemption: boolean;
}): string {
  if (input.days <= 0) return '0';
  const days = String(input.days);
  const annual = sub(
    div(mul(input.income, '360'), days, 10),
    input.raisedExemption ? RAISED_EXEMPTION : EXEMPTION,
  );
  return sub(div(mul(egAnnualTax(annual), days), '360', 10), input.withheld);
}

/** Martyrs' families fund, law 16 of 2018: 5 in 10,000 of the wage, from the employee. */
export const EG_MARTYRS_RATE = '0.0005';

// ---------- overtime ----------

/** Pay for one hour of overtime, on an 8-hour day and a 30-day month. */
export function overtimeRates(country: Country, wage: string, basic: string) {
  const hour = div(wage, '240', 10);
  if (country === 'SA') {
    // Labour law art. 107: the hour's wage plus half of the basic hour, day or night.
    const rate = add(hour, div(basic, '480', 10));
    return { day: rate, night: rate };
  }
  // Law 14 of 2025 art. 121.
  return { day: mul(hour, '1.35'), night: mul(hour, '1.70') };
}

// ---------- leave ----------

function yearlyLeave(country: Country, serviceYear: number, age: number | null): number {
  if (country === 'SA') return serviceYear < 5 ? 21 : 30;
  if (serviceYear >= 10 || (age !== null && age >= 50)) return 30;
  return serviceYear === 0 ? 15 : 21;
}

export interface LeaveFacts {
  country: Country;
  hireDate: Date;
  birthDate: Date | null;
  annualLeaveDays: number | null;
  openingLeaveDays: string;
  openingLeaveDate: Date | null;
}

/** Annual leave earned day by day, plus what was owed at the start, less what was taken. */
export function leaveBalance(
  e: LeaveFacts,
  taken: { startDate: Date; days: string }[],
  asOf: Date,
): string {
  const from = e.openingLeaveDate ? later(addDays(e.openingLeaveDate, 1), e.hireDate) : e.hireDate;
  let earned = 0;
  for (let y = 0; y < 80; y++) {
    const start = addYears(e.hireDate, y);
    if (start > asOf) break;
    const end = addDays(addYears(e.hireDate, y + 1), -1);
    const days = daysBetween(later(start, from), earlier(end, asOf));
    if (days <= 0) continue;
    const age = e.birthDate
      ? Math.floor((start.getTime() - e.birthDate.getTime()) / (365.25 * DAY))
      : null;
    const yearly = e.annualLeaveDays ?? yearlyLeave(e.country, y, age);
    earned += (yearly * days) / daysBetween(start, end);
  }
  const used = taken.filter((l) => l.startDate >= from && l.startDate <= asOf).map((l) => l.days);
  return round(sub(add(e.openingLeaveDays, earned.toFixed(6)), add('0', ...used)), 2);
}

export interface LeaveSpan {
  type: LeaveTypeKey;
  startDate: Date;
  endDate: Date;
  payPercent: number | null;
}

/** Saudi labour law art. 117: 30 days in full, 60 at three quarters, 30 unpaid, each year of illness. */
function saudiSickPercent(dayNo: number): number {
  return dayNo <= 30 ? 100 : dayNo <= 90 ? 75 : 0;
}

/**
 * Days of pay lost to leave between two dates, a day at half pay counting as half a day.
 * `leaves` must also hold the sick leave of the year before, for the steps of the law.
 */
export function daysLost(leaves: LeaveSpan[], from: Date, to: Date): string {
  let lost = 0;
  let sickYearStart: Date | null = null;
  let sickDay = 0;
  for (const l of [...leaves].sort((a, b) => a.startDate.getTime() - b.startDate.getTime())) {
    if (l.payPercent !== null) {
      const days = daysBetween(later(l.startDate, from), earlier(l.endDate, to));
      if (days > 0) lost += days * (100 - l.payPercent);
      continue;
    }
    for (let d = l.startDate; d <= l.endDate && d <= to; d = addDays(d, 1)) {
      if (!sickYearStart || d >= addYears(sickYearStart, 1)) {
        sickYearStart = d;
        sickDay = 0;
      }
      sickDay += 1;
      if (d >= from) lost += 100 - saudiSickPercent(sickDay);
    }
  }
  return (lost / 100).toFixed(2);
}

// ---------- end of service ----------

/** Years from the hire date to the end of the last day, the last one as a fraction. */
export function serviceYears(hireDate: Date, endDate: Date): string {
  const end = addDays(endDate, 1);
  let years = 0;
  while (addYears(hireDate, years + 1) <= end) years += 1;
  const start = addYears(hireDate, years);
  const rest = daysBetween(start, end) - 1;
  const length = daysBetween(start, addYears(hireDate, years + 1)) - 1;
  return add(String(years), div(String(rest), String(length), 10));
}

/**
 * Saudi labour law arts. 80, 84, 85 and 87: half a month for each of the first five years and a
 * month after, cut on resignation. Egypt, law 14 of 2025 art. 154: a month for each year when a
 * fixed-term contract of more than five years ends; other cases are covered by social insurance.
 */
export function endOfService(input: {
  country: Country;
  reason: EndReasonKey;
  contractType: 'open' | 'fixed';
  hireDate: Date;
  endDate: Date;
  wage: string;
}): string {
  const years = serviceYears(input.hireDate, input.endDate);
  const { reason, wage } = input;
  if (input.country === 'EG') {
    const due =
      input.contractType === 'fixed' &&
      (reason === 'employer' || reason === 'contract_end') &&
      compare(years, '5') > 0;
    return due ? mul(wage, years) : '0';
  }
  if (reason === 'for_cause') return '0';
  const early = compare(years, '5') > 0 ? '5' : years;
  const months = add(div(early, '2', 10), sub(years, early));
  const full = mul(wage, months);
  if (reason !== 'resignation' || compare(years, '10') >= 0) return full;
  if (compare(years, '2') < 0) return '0';
  return compare(years, '5') <= 0 ? div(full, '3', 10) : div(mul(full, '2'), '3', 10);
}

/**
 * What one month adds to the award the company would owe for ending the service: the award at the
 * end of the month less the award at the end of the month before, both on today's wage. Service
 * from before the first provisioned month, and the effect of a raise on it, are not caught up.
 * An Egyptian fixed-term award is due only past five years, but builds up from the first day, so
 * that no single month takes five years of expense.
 */
export function endOfServiceAccrual(input: {
  country: Country;
  contractType: 'open' | 'fixed';
  hireDate: Date;
  month: Date;
  wage: string;
}): string {
  const owed = (endDate: Date) => {
    if (endDate < input.hireDate) return '0';
    if (input.country === 'EG' && input.contractType === 'fixed') {
      return mul(input.wage, serviceYears(input.hireDate, endDate));
    }
    return endOfService({ ...input, reason: 'employer', endDate });
  };
  return sub(owed(monthEnd(input.month)), owed(addDays(input.month, -1)));
}
