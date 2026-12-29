import type { ProjectRef } from '../projects/data';
import type { ADJ_KIND, ADJ_STATUS } from './common';

export interface Adjustment {
  id: string;
  number: string | null;
  kind: keyof typeof ADJ_KIND;
  status: keyof typeof ADJ_STATUS;
  date: string;
  warehouseId: string;
  offsetAccountId: string;
  offsetAccount?: { code: string; nameAr: string; nameEn: string } | null;
  memo: string | null;
  journalEntryId: string | null;
  postedAt: string | null;
  contractLineId?: string | null;
  contractLineName?: string | null;
  projectId?: string | null;
  /** Both left out by an older server. */
  reversal?: { date: string; reason: string } | null;
  reversible?: boolean;
  project?: ProjectRef | null;
  lines: {
    lineNo: number;
    itemId: string;
    qty: string;
    unitCost: string | null;
    lotCode: string | null;
    expiryDate: string | null;
  }[];
}
