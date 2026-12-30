import { tr } from '../../lib/i18n';
import type { ProjectRef } from './data';

export const GUARANTEES = '/v1/projects/guarantees';

export type GuaranteeType = 'bid' | 'performance' | 'advance' | 'retention' | 'other';

export interface Guarantee {
  id: string;
  projectId: string | null;
  project: ProjectRef | null;
  type: GuaranteeType;
  bank: string;
  number: string;
  beneficiary: string;
  amount: string;
  issueDate: string;
  expiryDate: string;
  status: 'active' | 'released' | 'called';
  closedOn: string | null;
  notes: string | null;
  daysLeft: number;
  warning: 'expired' | 'expiring' | null;
}

export interface Guarantees {
  items: Guarantee[];
  outstanding: string;
  expiring: number;
  expired: number;
}

export const TYPES: Record<GuaranteeType, string> = {
  bid: 'ابتدائي (مناقصة)',
  performance: 'نهائي (حسن تنفيذ)',
  advance: 'دفعة مقدمة',
  retention: 'بديل المحتجز',
  other: 'أخرى',
};

/** What the row says of its state: an ended guarantee first says why, one still out its end. */
export function guaranteeState(g: Guarantee): { text: string; tone: string } {
  if (g.status === 'released') return { text: tr('مسترد'), tone: '' };
  if (g.status === 'called') return { text: tr('مسيَّل'), tone: 'is-bad' };
  if (g.warning === 'expired') return { text: tr('انتهت صلاحيته'), tone: 'is-bad' };
  if (g.warning === 'expiring') {
    return { text: tr('ينتهي خلال {days} يوم', { days: g.daysLeft }), tone: 'is-warn' };
  }
  return { text: tr('ساري'), tone: 'is-ok' };
}
