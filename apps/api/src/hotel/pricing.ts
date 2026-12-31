import type { TenantTx } from '@trova/db';
import { add, div, mul, roundToCurrency } from '@trova/money';

export interface Season {
  typeId: string;
  from: string;
  to: string;
  price: string;
  weekendPrice: string | null;
}
export interface PriceList {
  weekendDays: number[];
  types: Map<string, { nightly: string; weekend: string | null }>;
  seasons: Season[];
}
/** The agreed price of each night, keyed by the day it starts on. */
export type NightRates = Record<string, string>;

export const dayText = (d: Date): string => d.toISOString().slice(0, 10);

const DAY = 24 * 60 * 60 * 1000;

export async function priceList(tx: TenantTx): Promise<PriceList> {
  const settings = await tx.htlSettings.findFirst({ select: { weekendDays: true } });
  const types = await tx.htlRoomType.findMany({
    select: { id: true, nightlyPrice: true, weekendPrice: true },
  });
  const seasons = await tx.htlSeason.findMany();
  return {
    weekendDays: settings?.weekendDays ?? [4, 5],
    types: new Map(
      types.map((t) => [
        t.id,
        { nightly: t.nightlyPrice.toFixed(), weekend: t.weekendPrice?.toFixed() ?? null },
      ]),
    ),
    seasons: seasons.map((s) => ({
      typeId: s.typeId,
      from: dayText(s.fromDay),
      to: dayText(s.toDay),
      price: s.price.toFixed(),
      weekendPrice: s.weekendPrice?.toFixed() ?? null,
    })),
  };
}

/** What the list asks for one night: a season first, then the weekend, then the usual price. */
export function listPrice(list: PriceList, typeId: string, day: Date): string {
  const type = list.types.get(typeId)!;
  const on = dayText(day);
  const weekend = list.weekendDays.includes(day.getUTCDay());
  const season = list.seasons.find((s) => s.typeId === typeId && s.from <= on && on <= s.to);
  if (season) return (weekend && season.weekendPrice) || season.price;
  return (weekend && type.weekend) || type.nightly;
}

/** The nights of a booking priced from the list, keeping what was already agreed. */
export function listRates(
  list: PriceList,
  typeId: string,
  arrival: Date,
  nights: number,
  agreed: NightRates = {},
): NightRates {
  const out: NightRates = {};
  for (let i = 0; i < nights; i++) {
    const day = new Date(arrival.getTime() + i * DAY);
    out[dayText(day)] = agreed[dayText(day)] ?? listPrice(list, typeId, day);
  }
  return out;
}

/**
 * The price of each night of a stay. A booking with one rate costs it every night; one priced from
 * the list keeps its agreed nights, and a night past them (a guest who stayed on) is priced from
 * the list.
 */
export function ratesOfStay(
  stored: NightRates | null,
  flat: string,
  arrival: Date,
  nights: number,
  list: PriceList | null,
  typeId: string,
): string[] {
  if (!stored) return Array.from({ length: nights }, () => flat);
  return Object.values(listRates(list!, typeId, arrival, nights, stored));
}

/** Nights of one price that follow each other, as one line. */
export function rateRuns(rates: string[]): { rate: string; nights: number }[] {
  const runs: { rate: string; nights: number }[] = [];
  for (const rate of rates) {
    const last = runs.at(-1);
    if (last && last.rate === rate) last.nights++;
    else runs.push({ rate, nights: 1 });
  }
  return runs;
}

export const roomTotal = (rates: string[], currency: string): string[] =>
  rateRuns(rates).map((r) => roundToCurrency(mul(r.rate, String(r.nights)), currency));

/** The same day of the month, `n` months on; the 31st falls back to the month's last day. */
export function addMonths(from: Date, n: number): Date {
  const [y, m, d] = [from.getUTCFullYear(), from.getUTCMonth() + n, from.getUTCDate()];
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last)));
}

/** The months of a rented stay, counted from the arrival day. */
function months(arrival: Date, until: Date): { from: Date; to: Date; days: number }[] {
  const out = [];
  for (let k = 0; addMonths(arrival, k) < until; k++) {
    const from = addMonths(arrival, k);
    const to = addMonths(arrival, k + 1);
    out.push({ from, to, days: Math.round((to.getTime() - from.getTime()) / DAY) });
  }
  return out;
}

/** The end of the month of rent that starts at `from`. */
export function monthEnd(arrival: Date, from: Date): Date {
  return months(arrival, new Date(from.getTime() + DAY)).at(-1)!.to;
}

/**
 * The rent of [from, to): a whole month costs the monthly price, part of one costs its days out of
 * that month's days.
 */
export function rentFor(
  monthly: string,
  arrival: Date,
  from: Date,
  to: Date,
  currency: string,
): string {
  let total = '0';
  for (const m of months(arrival, to)) {
    const start = m.from > from ? m.from : from;
    const end = m.to < to ? m.to : to;
    const days = Math.round((end.getTime() - start.getTime()) / DAY);
    if (days <= 0) continue;
    total = add(
      total,
      days === m.days ? monthly : div(mul(monthly, String(days)), String(m.days), 6),
    );
  }
  return roundToCurrency(total, currency);
}

/** What each night of a rented stay is worth, for occupancy reports. */
export function rentNights(monthly: string, arrival: Date, departure: Date): NightRates {
  const out: NightRates = {};
  for (const m of months(arrival, departure)) {
    const each = div(monthly, String(m.days), 6);
    for (let d = m.from; d < m.to && d < departure; d = new Date(d.getTime() + DAY)) {
      out[dayText(d)] = each;
    }
  }
  return out;
}
