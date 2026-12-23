import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/** A calendar date as YYYY-MM-DD (Gregorian only, owner's decision). */
export const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export function toDate(s: string): Date {
  const d = new Date(`${s}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw new BadRequestException({ code: 'BAD_DATE', value: s });
  }
  return d;
}

export function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** First day of the month after `d`. */
export function addMonths(d: Date, n: number): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 86_400_000);
}
