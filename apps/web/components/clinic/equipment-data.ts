import type { Ask } from './ask-dialog';

export type CheckKind = 'preventive' | 'calibration' | 'electrical';
export type DeviceStatus = 'working' | 'out_of_order' | 'under_repair' | 'retired';
export type Criticality = 'low' | 'medium' | 'high';

export const CHECK: Record<CheckKind, string> = {
  preventive: 'صيانة وقائية',
  calibration: 'معايرة',
  electrical: 'فحص السلامة الكهربائية',
};
export const CHECK_KINDS = Object.keys(CHECK) as CheckKind[];
export const DEVICE_STATUS: Record<DeviceStatus, { text: string; tone: string }> = {
  working: { text: 'يعمل', tone: 'is-ok' },
  out_of_order: { text: 'معطّل', tone: 'is-bad' },
  under_repair: { text: 'تحت الإصلاح', tone: 'is-warn' },
  retired: { text: 'خارج الخدمة', tone: '' },
};
export const CRITICALITY: Record<Criticality, string> = {
  low: 'أهمية عادية',
  medium: 'أهمية متوسطة',
  high: 'جهاز حرج',
};
export const EVENT = {
  check: 'فحص دوري',
  fault: 'بلاغ عطل',
  repair_start: 'بدء الإصلاح',
  repaired: 'إتمام الإصلاح',
  retired: 'إخراج من الخدمة',
} as const;

export interface Plan {
  kind: CheckKind;
  intervalDays: number;
  nextDue: string;
  lastDone: string | null;
}
export interface Device {
  id: string;
  code: string;
  name: string;
  category: string | null;
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  branchId: string;
  branch: string;
  place: string | null;
  criticality: Criticality;
  status: DeviceStatus;
  plans: Plan[];
}
export interface DeviceEvent {
  id: string;
  kind: keyof typeof EVENT;
  checkKind: CheckKind | null;
  passed: boolean | null;
  date: string;
  doneBy: string | null;
  notes: string | null;
  recordedBy: string | null;
}
export interface DeviceFile extends Device {
  today: string;
  supplierId: string | null;
  supplier: string | null;
  assetId: string | null;
  asset: string | null;
  purchaseDate: string | null;
  warrantyUntil: string | null;
  events: DeviceEvent[];
}
export interface DueList {
  today: string;
  checks: {
    device: { id: string; code: string; name: string; place: string | null };
    kind: CheckKind;
    nextDue: string;
    overdue: boolean;
  }[];
  down: { id: string; code: string; name: string; place: string | null; status: DeviceStatus }[];
}

/** What is asked for when a fault, a repair or a retirement is recorded. */
export const DEVICE_ASKS: Record<
  'faults' | 'repair-start' | 'repaired' | 'retire',
  { title: string; asks: Ask[] }
> = {
  faults: {
    title: 'الإبلاغ عن عطل',
    asks: [{ key: 'notes', label: 'وصف العطل', type: 'long' }],
  },
  'repair-start': {
    title: 'بدء الإصلاح',
    asks: [{ key: 'doneBy', label: 'من يتولى الإصلاح' }],
  },
  repaired: {
    title: 'إتمام الإصلاح',
    asks: [
      { key: 'date', label: 'تاريخ الإصلاح', type: 'date' },
      { key: 'doneBy', label: 'من أصلحه' },
      { key: 'notes', label: 'ما تم', type: 'long' },
    ],
  },
  retire: {
    title: 'إخراج من الخدمة',
    asks: [{ key: 'reason', label: 'السبب', type: 'long' }],
  },
};
