'use client';

import { api } from '../../lib/api';
import { daysText } from '../../lib/format';
import { today } from '../../lib/ledger';
import { can, type Access } from '../../lib/nav';
import { useSession } from '../../lib/session';
import type { IconName } from '../icon';
import { useLoad } from '../sales/common';
import { tr } from '../../lib/i18n';

export const LEADS = '/v1/crm/leads';
export const STAGES = '/v1/crm/stages';
export const ACTIVITIES = '/v1/crm/activities';

export interface Stage {
  id: string;
  name: string;
}
export interface Owner {
  userId: string;
  email: string;
}
export type LeadStatus = 'open' | 'won' | 'lost';
export type ActivityKind = 'call' | 'meeting' | 'message' | 'task' | 'note';

export interface Lead {
  id: string;
  title: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  source: string | null;
  stageId: string;
  status: LeadStatus;
  expectedValue: string | null;
  expectedClose: string | null;
  ownerId: string | null;
  customerId: string | null;
  lostReason: string | null;
  closedAt: string | null;
  createdAt: string;
}
export interface LeadRow extends Lead {
  next: { kind: ActivityKind; dueDate: string } | null;
}
export interface LeadList {
  rows: LeadRow[];
  totals: { stageId: string; count: number; value: string }[];
}
export interface Activity {
  id: string;
  kind: ActivityKind;
  summary: string;
  dueDate: string | null;
  doneAt: string | null;
  createdBy: string;
  createdAt: string;
}
export interface LeadDetail extends Lead {
  notes: string | null;
  customer: { id: string; code: string; nameAr: string } | null;
  activities: Activity[];
  quotes: { id: string; number: string | null; status: string; date: string; total: string }[];
}
export interface FollowUp {
  id: string;
  kind: ActivityKind;
  summary: string;
  dueDate: string;
  lead: {
    id: string;
    title: string;
    contactName: string | null;
    phone: string | null;
    ownerId: string | null;
  };
}

export const LEAD_STATUS: Record<LeadStatus, { text: string; tone: string }> = {
  open: { text: 'مفتوحة', tone: 'is-info' },
  won: { text: 'رابحة', tone: 'is-ok' },
  lost: { text: 'خاسرة', tone: 'is-bad' },
};

export const ACTIVITY: Record<ActivityKind, { text: string; icon: IconName }> = {
  call: { text: 'اتصال', icon: 'phone' },
  meeting: { text: 'اجتماع', icon: 'contacts' },
  message: { text: 'رسالة', icon: 'message' },
  task: { text: 'مهمة', icon: 'approvals' },
  note: { text: 'ملاحظة', icon: 'info' },
};

export const SOURCE: Record<string, string> = {
  website: 'الموقع',
  referral: 'ترشيح من عميل',
  phone: 'اتصال وارد',
  social: 'وسائل التواصل',
  visit: 'زيارة',
  exhibition: 'معرض',
  other: 'أخرى',
};

/** How a day reads next to today, and whether it is behind us. */
export function dueText(day: string, now = today()): { text: string; tone: string } {
  const n = Math.round((Date.parse(day) - Date.parse(now)) / 86_400_000);
  if (n === 0) return { text: tr('اليوم'), tone: 'is-warn' };
  // Both words before it put the dual in the genitive.
  const days = Math.abs(n) === 2 ? tr('يومين') : daysText(Math.abs(n));
  if (n < 0) return { text: tr('تأخير {days}', { days }), tone: 'is-bad' };
  return { text: n === 1 ? tr('غدًا') : tr('بعد {days}', { days }), tone: '' };
}

/** The people an opportunity can be given to, and how to name one. */
export function useOwners() {
  const { me } = useSession();
  const { data } = useLoad(() => api<Owner[]>('/v1/crm/owners'), 'owners');
  const ownerName = (id: string | null) =>
    id === null
      ? tr('بدون مسؤول')
      : id === me.user.id
        ? tr('أنا')
        : (data?.find((o) => o.userId === id)?.email ?? tr('مستخدم سابق'));
  return { owners: data ?? [], ownerName };
}

/** Customers and quotes are the sales app's: a company may run the CRM without it. */
export const canSell = (access: Access, permission: string) =>
  access.modules.includes('sales') && can(access, permission);
