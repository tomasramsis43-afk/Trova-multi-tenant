export interface Category {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  method: 'straight_line' | 'declining_balance';
  usefulLifeMonths: number;
  assetAccountId: string;
  accumulatedAccountId: string;
  expenseAccountId: string;
}
export interface Asset {
  id: string;
  categoryId: string;
  branchId: string;
  code: string;
  name: string;
  status: 'active' | 'disposed' | 'reversed';
  /** Set when registering posted a purchase entry. */
  journalEntryId?: string | null;
  acquisitionDate: string;
  depreciationStart: string;
  method: Category['method'];
  usefulLifeMonths: number;
  monthsDepreciated: number;
  cost: string;
  salvageValue: string;
  accumulated: string;
}
export interface AssetDetail extends Asset {
  depreciation: { month: string; amount: string }[];
  /** The disposal in force: posted, or waiting for approval. */
  disposal?: {
    status: 'pending_approval' | 'posted';
    date: string;
    proceeds: string;
    reason: string;
  } | null;
}
export interface DepreciationRun {
  id: string;
  month: string;
  branchId: string;
  total: string;
  scheduled: boolean;
  journalNumber: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  reversalNumber: string | null;
}
export interface DepreciationSchedule {
  enabled: boolean;
  lastMonth: string | null;
  lastRunAt: string | null;
  lastError: string | null;
}
export interface Branch {
  id: string;
  nameAr: string;
  isActive: boolean;
}

export const METHOD: Record<Category['method'], string> = {
  straight_line: 'القسط الثابت',
  declining_balance: 'القسط المتناقص',
};
