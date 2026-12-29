import type { GroupId } from '../nav';

export type Cell = string | number | null;
export type Row = Record<string, Cell>;

export type ColumnType =
  | 'text'
  | 'money'
  | 'qty'
  | 'count'
  /** One decimal already, such as nights of an average stay. */
  | 'decimal'
  | 'percent'
  | 'date'
  /** Minutes since midnight. */
  | 'time'
  /** A length of time in minutes. */
  | 'duration';

export interface Column {
  key: string;
  title: string;
  type?: ColumnType;
  /** What each code the server sends is called. */
  labels?: Readonly<Record<string, string>>;
  /** Where a click on the cell goes; null for a row with nowhere to go. */
  href?: (row: Row) => string | null;
}

/**
 * How one report reads. What it needs and how it is worked out is the server's
 * (apps/api/src/reports); a test keeps the two in step.
 */
export interface ReportInfo {
  id: string;
  title: string;
  /** One line: what it answers, and what its figures count. */
  about: string;
  /** The heading it sits under on the reports page. */
  group: GroupId;
  /** `now` takes no dates. */
  period: 'range' | 'now';
  columns: readonly Column[];
  /** Figures of the whole report, shown above the table. */
  figures?: readonly Column[];
  /** The column drawn as bars beside its numbers. */
  bar?: string;
  /** The screen in lib/nav whose line of business this report belongs to, when it is not all. */
  screen?: string;
  /** Only for a company that builds sites and gives work out to subcontractors. */
  sites?: boolean;
}
