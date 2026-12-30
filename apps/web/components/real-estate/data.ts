export const RE = '/v1/realestate';

export interface Unit {
  id: string;
  code: string;
  kind: 'residential' | 'commercial' | 'other';
  floor: string | null;
  area: string | null;
  defaultRent: string | null;
  isActive: boolean;
  status: 'vacant' | 'rented' | 'reserved' | 'sold';
  saleId: string | null;
  leaseId: string | null;
  tenant: string | null;
  until: string | null;
}
export interface Property {
  id: string;
  name: string;
  branchId: string;
  address: string | null;
  ownerId: string | null;
  owner: string | null;
  feePercent: string;
  isActive: boolean;
  units: Unit[];
}
export interface Owner {
  id: string;
  name: string;
  phone: string | null;
}
export interface Options {
  currency: string;
  branches: {
    id: string;
    nameAr: string;
    accounts: { id: string; code: string; nameAr: string }[];
  }[];
  taxCodes: { id: string; nameAr: string; rate: string }[];
}
export interface LeaseRow {
  id: string;
  number: string;
  tenant: string;
  property: string;
  unit: string;
  startDate: string;
  endDate: string;
  amount: string;
  frequencyMonths: number;
  status: 'active' | 'ended' | 'cancelled';
}
export interface UnitRequest {
  id: string;
  branchId: string;
  title: string;
  details: string | null;
  status: 'open' | 'done' | 'cancelled';
  reportedOn: string;
  closedOn: string | null;
  cost: string | null;
  recharged: boolean;
  fromTenant: boolean;
  unit: string;
  property: string;
  managed: boolean;
  tenant: string | null;
  /** Its tenant's contract still runs, so a part of the cost may be asked of them. */
  chargeable: boolean;
}

export interface BillShare {
  unit: string;
  tenant: string | null;
  amount: string;
  charged: boolean;
}

export interface Bill {
  id: string;
  branchId: string;
  property: string;
  managed: boolean;
  kind: keyof typeof BILL_KINDS;
  note: string | null;
  date: string;
  dueDate: string;
  total: string;
  paid: 'owner' | 'company' | null;
  cancelled: boolean;
  shares: BillShare[];
}

export const BILL_KINDS = {
  water: 'مياه',
  electricity: 'كهرباء',
  service: 'خدمات مشتركة',
} as const;

export interface Installment {
  id: string;
  seq: number;
  /** What a charge beside the rent is for. */
  note: string | null;
  dueDate: string;
  periodFrom: string | null;
  periodTo: string | null;
  amount: string;
  paid: string;
  invoiceId: string | null;
  cancelled: boolean;
  collections: {
    id: string;
    date: string;
    amount: string;
    number: string | null;
    account: string;
    reversed: boolean;
  }[];
}
export interface Lease extends LeaseRow {
  branchId: string;
  phone: string | null;
  deposit: string;
  depositHeld: string;
  escalationPercent: string;
  externalNo: string | null;
  notes: string | null;
  endedOn: string | null;
  managed: boolean;
  owner: string | null;
  taxCodeId: string;
  tenantVat: string | null;
  address: string | null;
  unitKind: Unit['kind'];
  floor: string | null;
  area: string | null;
  renewal: { id: string; number: string } | null;
  renewedFrom: { id: string; number: string } | null;
  installments: Installment[];
}
export interface DueRow {
  id: string;
  /** A rent instalment has its lease, a unit sale's has its sale. */
  leaseId?: string;
  saleId?: string;
  invoiceId?: string | null;
  number: string;
  branchId: string;
  tenant: string;
  phone: string | null;
  property: string;
  unit: string;
  seq: number;
  note?: string | null;
  dueDate: string;
  amount: string;
  open: string;
  overdue: boolean;
}

export interface StatementLine {
  date: string;
  kind: 'rent' | 'deposit' | 'payout' | 'expense' | 'fee';
  reversed: boolean;
  text: string;
  amount: string;
  moveId?: string;
}
export interface Statement {
  owner: Owner;
  opening: string;
  lines: StatementLine[];
  closing: string;
  available: string;
  feeDue: string;
}

export const LINE_KINDS = {
  rent: 'إيجار محصّل',
  deposit: 'خصم من مبلغ ضمان',
  payout: 'سداد مستحقات المالك',
  expense: 'مصروف على المالك',
  fee: 'أتعاب الإدارة',
} as const;

export interface Sale {
  id: string;
  number: string;
  branchId: string;
  buyer: string;
  phone: string | null;
  property: string;
  unit: string;
  date: string;
  price: string;
  /** Received from the buyer, whatever became of the sale. */
  paid: string;
  credited: string;
  cancelled: boolean;
  invoiceId: string;
  externalNo: string | null;
  installments: { id: string; seq: number; dueDate: string; amount: string; paid: string }[];
}

export const UNIT_KINDS = { residential: 'سكني', commercial: 'تجاري', other: 'أخرى' } as const;
export const UNIT_STATUS = {
  vacant: 'شاغرة',
  rented: 'مؤجرة',
  reserved: 'محجوزة',
  sold: 'مباعة',
} as const;
export const FREQUENCIES = { 1: 'شهري', 3: 'ربع سنوي', 6: 'نصف سنوي', 12: 'سنوي' } as const;

/** What a property brought in over a period. */
export interface IncomeRow {
  id: string;
  name: string;
  owner: string | null;
  rent: string;
  sales: string;
  forOwner: string;
  fee: string;
}
