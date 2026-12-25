import type { PaymentRow } from './types';
// Shapes and small rules of the owner panel (docs/OWNER_PANEL.md).
import type { PlanView } from './types';

export type PlatformPlan = PlanView & {
  countryCode: 'SA' | 'EG';
  modules: string[];
  isActive: boolean;
};

export const FILTERS = [
  ['', 'الكل'],
  ['trialing', 'تجريبية'],
  ['active', 'نشطة'],
  ['past_due', 'متأخرة السداد'],
  ['suspended', 'متوقفة'],
  ['cancelled', 'ملغاة'],
  ['deletion_soon', 'قاربت الحذف'],
] as const;
export type CompanyFilter = (typeof FILTERS)[number][0];

export type Overview = Record<
  Exclude<CompanyFilter, ''> | 'total' | 'openTickets' | 'users',
  number
>;

export interface UserRow {
  id: string;
  login: string;
  staff: boolean;
  phone: string | null;
  status: 'active' | 'disabled';
  emailVerified: boolean;
  mfaEnabled: boolean;
  createdAt: string;
  companies: { id: string; name: string; status: string; roles: string[]; support: boolean }[];
}

export interface CompanyRow {
  id: string;
  legalName: string;
  countryCode: string;
  createdAt: string;
  status: string;
  planKey: string | null;
  planNameAr: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  deletionDueAt: string | null;
  activeUsers: number;
}

export interface HistoryRow {
  action: string;
  fromStatus: string | null;
  toStatus: string;
  periodEnd: string | null;
  reason: string;
  paymentRef: string | null;
  actorEmail: string | null;
  at: string;
}

export type EventRow = HistoryRow & { id: string; companyId: string; companyName: string };

export interface CompanyDetail {
  id: string;
  legalName: string;
  tradeName: string | null;
  countryCode: string;
  vatNumber: string | null;
  crNumber: string | null;
  sector: string | null;
  createdAt: string;
  ownerEmails: string[];
  activeUsers: number;
  modules: string[];
  subscription: {
    status: string;
    storedStatus: string;
    plan: { id: string; key: string; nameAr: string } | null;
    trialEndsAt: string | null;
    currentPeriodEnd: string | null;
    userLimit: number | null;
    discountPercent?: string;
    deletionDueAt: string | null;
  } | null;
  history: HistoryRow[];
  payments: PaymentRow[];
}

export const COUNTRY: Record<string, string> = { SA: 'السعودية', EG: 'مصر' };

export type SubAction = 'activate' | 'extend_trial' | 'discount' | 'suspend' | 'cancel';

/** The changes that make sense now. Suspending twice would restart the 90 days before deletion. */
export function actionsFor(sub: CompanyDetail['subscription']): SubAction[] {
  if (!sub) return [];
  const out: SubAction[] = ['activate'];
  if (sub.storedStatus === 'trialing' || sub.storedStatus === 'suspended') out.push('extend_trial');
  if (['trialing', 'active', 'past_due'].includes(sub.status)) out.push('suspend');
  if (sub.storedStatus !== 'cancelled') out.push('cancel');
  return out;
}

/**
 * Suggested last day (YYYY-MM-DD) of the next paid period: one month or year after the
 * current one, or after today when nothing paid is running. Day 31 falls back to the month's end.
 */
export function nextPeriodEnd(
  interval: string,
  currentPeriodEnd: string | null,
  now = new Date(),
): string {
  const current = currentPeriodEnd ? new Date(currentPeriodEnd) : null;
  const from = current && current > now ? current : now;
  const months = interval === 'year' ? 12 : 1;
  const y = from.getUTCFullYear();
  const m = from.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(from.getUTCDate(), lastDay))).toISOString().slice(0, 10);
}
