export interface NotificationItem {
  id: string;
  kind: string;
  titleAr: string;
  bodyAr: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';

export interface Account {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  type: AccountType;
  parentId: string | null;
  isPostable: boolean;
  controlKind: string | null;
  currency: string | null;
  isActive: boolean;
  version: number;
}

export interface FiscalPeriod {
  id: string;
  number: number;
  startDate: string;
  endDate: string;
  status: 'open' | 'soft_closed' | 'closed';
}

export interface FiscalYear {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  periods: FiscalPeriod[];
}

export interface JournalRow {
  id: string;
  number: string | null;
  date: string;
  status: 'draft' | 'posted' | 'reversed';
  sourceType: string | null;
  memo: string | null;
  reversalOfId: string | null;
}

export interface JournalLine {
  lineNo: number;
  accountId: string;
  debit: string;
  credit: string;
  currency: string | null;
  fxRate: string;
  debitBase: string;
  creditBase: string;
  costCenterId: string | null;
  description: string | null;
}

export interface JournalEntry extends JournalRow {
  branchId: string | null;
  sourceId: string | null;
  postedAt: string | null;
  lines: JournalLine[];
}

export interface StatementLine {
  accountId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  amount: string;
}

export interface Section {
  lines: StatementLine[];
  total: string;
}

export interface TrialBalance {
  rows: {
    accountId: string;
    code: string;
    nameAr: string;
    type: AccountType;
    opening: string;
    debit: string;
    credit: string;
    closing: string;
  }[];
  totals: { debit: string; credit: string };
}

export interface Ledger {
  account: { code: string; nameAr: string; nameEn: string; type: AccountType };
  opening: string;
  lines: {
    entryId: string;
    number: string;
    date: string;
    memo: string | null;
    description: string | null;
    debit: string;
    credit: string;
    balance: string;
  }[];
  closing: string;
}

export interface IncomeStatement {
  from: string;
  to: string;
  revenue: Section;
  expenses: Section;
  netIncome: string;
}

export interface BalanceSheet {
  asOf: string;
  assets: Section;
  liabilities: Section;
  equity: Section & { unclosedResult: string };
  totalLiabilitiesAndEquity: string;
  balanced: boolean;
}

export interface ApprovalLevel {
  level: number;
  approverType: 'role' | 'user';
  approverId: string;
  minApprovals: number;
}

export interface ApprovalRequest {
  id: string;
  docType: string;
  docId: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  currentLevel: number;
  levels: ApprovalLevel[];
  facts: { amount?: string; currency?: string; branchId?: string };
  requestedBy: string;
}

export interface ApprovalDetail extends ApprovalRequest {
  createdAt: string;
  decidedAt: string | null;
  actions: {
    level: number;
    actorId: string;
    onBehalfOf: string | null;
    decision: 'approve' | 'reject';
    comment: string | null;
    at: string;
  }[];
}
