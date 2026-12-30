import type { TenantTx } from '@trova/db';
import { mul, roundToCurrency } from '@trova/money';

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
