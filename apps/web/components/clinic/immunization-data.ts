import { tr } from '../../lib/i18n';
/** «عند الولادة», «عمر شهرين», «عمر 6 أشهر», «عمر 12 شهرًا». */
export function doseAgeText(n: number, unit: 'day' | 'month'): string {
  if (n === 0) return tr('عند الولادة');
  const tail = n % 100;
  const month = unit === 'month';
  if (n === 1) return month ? tr('عمر شهر') : tr('عمر يوم');
  if (n === 2) return month ? tr('عمر شهرين') : tr('عمر يومين');
  if (tail >= 3 && tail <= 10) return month ? tr('عمر {n} أشهر', { n }) : tr('عمر {n} أيام', { n });
  if (tail >= 11) return month ? tr('عمر {n} شهرًا', { n }) : tr('عمر {n} يومًا', { n });
  return month ? tr('عمر {n} شهر', { n }) : tr('عمر {n} يوم', { n });
}

export type DoseState = 'given' | 'overdue' | 'due' | 'upcoming' | 'later';

export const DOSE_STATE: Record<DoseState, { text: string; tone: string }> = {
  given: { text: 'أُعطيت', tone: 'is-ok' },
  overdue: { text: 'متأخرة', tone: 'is-bad' },
  due: { text: 'مستحقة', tone: 'is-warn' },
  upcoming: { text: 'قريبة', tone: 'is-info' },
  later: { text: 'لاحقًا', tone: '' },
};

/** What the server asks to have confirmed before it writes a dose down. */
export const ACKS: Record<string, 'earlyAck' | 'expiredAck'> = {
  VACCINE_TOO_EARLY: 'earlyAck',
  VACCINE_EXPIRED_LOT: 'expiredAck',
};
export type Acks = { earlyAck?: boolean; expiredAck?: boolean };

export interface VaccineDose {
  doseNo: number;
  dueAge: number;
  dueUnit: 'day' | 'month';
  minIntervalDays: number | null;
}
export interface Vaccine {
  id: string;
  name: string;
  itemId: string | null;
  item: string | null;
  isActive: boolean;
  doses: VaccineDose[];
}
export interface ImmunizationRecord {
  id: string;
  vaccineId: string;
  vaccine: string;
  doseNo: number;
  givenOn: string;
  lotNo: string | null;
  expiry: string | null;
  site: string | null;
  givenBy: string;
  here: boolean;
  outsidePlace: string | null;
  note: string | null;
  earlyAck: boolean;
  expiredAck: boolean;
  fromStock: boolean;
  billed: boolean;
  voided: { at: string; by: string | null; reason: string | null } | null;
  history: { at: string; by: string | null; reason: string }[];
}
export interface ScheduledDose {
  vaccineId: string;
  vaccine: string;
  doseNo: number;
  dueDate: string | null;
  givenOn: string | null;
  state: DoseState | null;
}
export interface ImmunizationFile {
  today: string;
  patient: { name: string; fileNo: string; birthDate: string | null; allergies: string | null };
  schedule: ScheduledDose[];
  records: ImmunizationRecord[];
}
export interface GiveOptions {
  fromStock: boolean;
  tracked: boolean;
  warehouses: { id: string; nameAr: string }[];
  lots: { warehouseId: string; lotCode: string; expiry: string | null; qty: string }[];
  visits: { id: string; doctor: string }[];
  services: { id: string; name: string; price: string }[];
}
export interface DueChildren {
  today: string;
  total: number;
  rows: {
    patientId: string;
    name: string;
    fileNo: string;
    phone: string | null;
    doses: { vaccine: string; doseNo: number; dueDate: string; state: DoseState }[];
  }[];
}
