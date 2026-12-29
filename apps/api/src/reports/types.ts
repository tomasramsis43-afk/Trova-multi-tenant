import type { Prisma, TenantTx } from '@trova/db';
import type { Ctx } from '../restaurant/common.js';

export type Cell = string | number | null;
export type Row = Record<string, Cell>;

/** What a report is given: the company, its calendar and money, the period and the branches. */
export interface ReportInput {
  tx: TenantTx;
  ctx: Ctx;
  /** Both days included. For a `now` report they are both today. */
  from: Date;
  to: Date;
  /** Today on the company's own calendar. */
  today: Date;
  timezone: string;
  currency: string;
  /** A condition on a branch column: the branches asked for, never one outside the user's. */
  inBranch(column: Prisma.Sql): Prisma.Sql;
}

export interface ReportResult {
  rows: Row[];
  /** Figures of the whole report that adding its rows up would get wrong. */
  figures?: Row;
}

/** The most rows of a list of items: a large catalogue is no reason to ask for fewer days. */
export const MANY = 20000;

/** One report. What it is called and how its columns look lives in apps/web/lib/reports. */
export interface ReportDef {
  id: string;
  module: string;
  /** Every one of these is needed. */
  needs: readonly [string, ...string[]];
  /** `now` takes no dates: what is so at this moment. */
  period: 'range' | 'now';
  /** Its data has no branch: only for someone who holds the permission company-wide. */
  company?: boolean;
  /** It names patients or guests: who read it is kept in the audit log. */
  personal?: boolean;
  /** More rows than the usual limit. */
  most?: number;
  /** The longest period in days, where it is less than the usual one. */
  days?: number;
  /** Money and quantity columns to add up under the table. */
  sums?: readonly string[];
  run(input: ReportInput): Promise<ReportResult>;
}
