import { api } from '../../lib/api';

export interface PlanRow {
  id: string;
  seq: number;
  dueDate: string;
  amount: string;
  paid: string;
}

export interface Plan {
  id: string;
  branchId: string;
  invoiceId: string;
  number: string;
  customerId: string;
  customer: string;
  phone: string | null;
  date: string;
  price: string;
  downPayment: string;
  paid: string;
  open: string;
  overdue: string;
  cancelled: boolean;
  nextDue: string | null;
  nextAmount: string | null;
  guarantorName: string | null;
  guarantorPhone: string | null;
  guarantorIdNo: string | null;
  notes: string | null;
  installments: PlanRow[];
}

export interface DueRow {
  id: string;
  planId: string;
  number: string;
  customer: string;
  phone: string | null;
  seq: number;
  dueDate: string;
  open: string;
  overdue: boolean;
}

export interface MoneyAccount {
  id: string;
  code: string;
  nameAr: string;
  isActive: boolean;
  branchId?: string | null;
}

/** The accounts money can go into, as the receipt form lists them. */
export async function moneyAccounts(): Promise<MoneyAccount[]> {
  const found = await api<{ accounts: MoneyAccount[] }>('/v1/sales/receipts/options');
  return found.accounts.filter((a) => a.isActive !== false);
}

export const PLANS = '/v1/sales/installment-sales';
