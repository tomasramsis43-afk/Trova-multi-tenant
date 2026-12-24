export interface NotificationItem {
  id: string;
  kind: string;
  titleAr: string;
  /** Missing from an older server. */
  titleEn?: string;
  bodyAr: string | null;
  bodyEn?: string | null;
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

export interface CostCenter {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
}

export interface JournalEntry extends JournalRow {
  branchId: string | null;
  sourceId: string | null;
  /** 'opening' is the imported opening balances: deleted and imported again, never edited. */
  purpose?: string;
  postedAt: string | null;
  /** Set on the entry of an expense voucher, whose lines are not edited by hand. */
  expense?: { payee: string } | null;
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

export interface PermissionDef {
  key: string;
  module: string;
  nameAr: string;
  nameEn: string;
}

export interface RoleView {
  id: string;
  key: string;
  nameAr: string;
  nameEn: string;
  isSystem: boolean;
  permissions: string[];
  memberCount: number;
}

export interface MemberView {
  id: string;
  userId: string;
  email: string;
  status: string;
  joinedAt: string | null;
  support?: boolean;
  /** An employee account without email, run by the company. */
  staff?: boolean;
  roles: {
    roleId: string;
    roleKey: string;
    scopeType: 'tenant' | 'branch';
    scopeId: string | null;
  }[];
}

export interface InvitationView {
  id: string;
  email: string;
  roleId: string;
  scopeType: string;
  scopeId: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface CompanyView {
  id: string;
  legalName: string;
  tradeName: string | null;
  countryCode: string;
  baseCurrency: string;
  timezone: string;
  defaultLocale: 'ar' | 'en';
  vatNumber: string | null;
  crNumber: string | null;
  sector: string | null;
  logo?: string | null;
  // Missing on a server that has not been redeployed yet.
  street?: string | null;
  buildingNo?: string | null;
  district?: string | null;
  city?: string | null;
  postalCode?: string | null;
}

export interface BranchView {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
  version: number;
}

export interface AuditRow {
  id: string;
  at: string;
  action: string;
  entity: string;
  entityId: string | null;
  actorId: string | null;
  actorEmail: string | null;
  before: unknown;
  after: unknown;
}

export interface PlanView {
  id: string;
  key: string;
  nameAr: string;
  nameEn: string;
  currency: string;
  basePrice: string;
  perUserPrice: string;
  includedUsers: number;
  maxUsers: number | null;
  billingInterval: string;
}

export interface SubscriptionView {
  status: string;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  deletionDueAt: string | null;
  plan: PlanView | null;
  userLimit: number | null;
  activeUsers: number;
  modules: string[];
  history: { action: string; toStatus: string; periodEnd: string | null; at: string }[];
}

export interface DocTypeDef {
  key: string;
  module: string;
  nameAr: string;
  nameEn: string;
}

export type PolicyCondition =
  | { field: 'amount'; op: 'gt' | 'gte' | 'lt' | 'lte' | 'eq'; value: string }
  | { field: 'currency'; op: 'in'; value: string[] }
  | { field: 'branchId'; op: 'in'; value: string[] };

export interface PolicyView {
  id: string;
  docType: string;
  name: string;
  priority: number;
  conditions: PolicyCondition[];
  isActive: boolean;
  version: number;
  levels: ApprovalLevel[];
}

export interface DelegationView {
  id: string;
  fromUser: string;
  toUser: string;
  startsAt: string;
  endsAt: string;
}

export interface ColleagueView {
  userId: string;
  email: string;
}

export interface PosDeviceView {
  id: string;
  code: string;
  name: string;
  warehouse: string | null;
  isActive: boolean;
  createdAt: string;
  revokedAt: string | null;
}

export interface PosSaleView {
  id: string;
  deviceId: string;
  seq: number;
  soldAt: string;
  total: string;
  /** The part that was not cash. */
  nonCash: string;
  status: 'pending' | 'posted' | 'failed' | 'review';
  errorCode: string | null;
  late: boolean;
  flags: string[];
  approvedAt?: string | null;
  kind: 'sale' | 'return';
  /** On a return: the sale it takes back, when it is known. */
  original: { deviceId: string; seq: number } | null;
}

export interface PosShiftView {
  id: string;
  deviceId: string;
  openedAt: string;
  closedAt: string;
  expected: string;
  counted: string;
  difference: string;
  /** Taken by other methods, less what went back the same way. */
  nonCash: string;
  differencePosted: boolean;
  differenceError: string | null;
  openingCash?: string;
  previousCounted?: string | null;
}

export interface PosMethodView {
  id: string;
  name: string;
  accountId: string;
  isActive: boolean;
}

export interface PosRefusedSaleView {
  id: string;
  deviceId: string;
  errorCode: string;
  payload: string;
  createdAt: string;
  /** Missing from a server that has not been redeployed. */
  cashier?: string | null;
  items?: { name: string | null; qty: string }[];
}

export interface PaymentRow {
  id: string;
  amount: string;
  currency: string;
  seats: number;
  status: string;
  isTest: boolean;
  needsReview: boolean;
  createdAt: string;
  paidAt: string | null;
}

export interface CheckoutPlan {
  id: string;
  nameAr: string;
  currency: string;
  billingInterval: string;
  basePrice: string;
  perUserPrice: string;
  includedUsers: number;
  minSeats: number;
  maxSeats: number;
  discountPercent?: string;
}

export interface CheckoutOptions {
  available: boolean;
  test: boolean;
  blocked: 'CONTACT_SUPPORT' | null;
  plans: CheckoutPlan[];
  payments: PaymentRow[];
}

export interface VatSide {
  rows: { category: string; rate: string; net: string; tax: string }[];
  net: string;
  tax: string;
  assets: { net: string; tax: string };
  other: string;
  ledger: string;
}

export interface VatReturn {
  sales: VatSide;
  purchases: VatSide;
  due: string;
}
