import { GENDER } from './data';

/** The fields where one value is kept, in the order they are compared. */
export const MERGE_FIELDS = {
  name: 'الاسم',
  phone: 'الجوال',
  nationalId: 'رقم الهوية',
  birthDate: 'تاريخ الميلاد',
  gender: 'النوع',
  address: 'العنوان',
  emergencyContact: 'للتواصل في الطوارئ',
  bloodGroup: 'فصيلة الدم المدوّنة',
  insurance: 'التأمين',
} as const;
export type MergeField = keyof typeof MERGE_FIELDS;

export const MERGE_TABLE_LABELS: Record<string, string> = {
  bookings: 'المواعيد',
  clinic_visits: 'الكشوف',
  clinic_orders: 'طلبات الفحوص والخدمات',
  clinic_admissions: 'الإقامات',
  clinic_emergencies: 'حالات الطوارئ',
  clinic_medical_reports: 'التقارير الطبية',
  clinic_consents: 'الإقرارات',
  clinic_referrals: 'التحويلات بين الأطباء',
  clinic_immunizations: 'التطعيمات',
  clinic_blood_groups: 'تأكيدات فصيلة الدم',
  clinic_blood_requests: 'طلبات الدم',
  clinic_claims: 'مطالبات الكشف',
  clinic_extra_claims: 'مطالبات الفحوص والإقامة',
  clinic_approvals: 'طلبات موافقة التأمين',
  clinic_appointment_requests: 'طلبات المواعيد من الموقع',
  clinic_incidents: 'بلاغات الحوادث',
};

export const CONFIRM_TEXT = {
  nationalId: 'رقما الهوية مختلفان، وتأكدت أن الملفين للمريض نفسه.',
  birthDate: 'تاريخا الميلاد مختلفان، وتأكدت أن الملفين للمريض نفسه.',
  gender: 'النوع مختلف بين الملفين، وتأكدت أنهما للمريض نفسه.',
  bloodGroup: 'الفصيلة المدوّنة المختارة تخالف الفصيلة المؤكدة في بنك الدم، وأريد إبقاءها.',
  inactive: 'الملف الباقي موقوف، وسيظل موقوفًا بعد الدمج.',
} as const;
export type Confirmable = keyof typeof CONFIRM_TEXT;

export const REASONS = {
  nationalId: 'رقم الهوية نفسه',
  nameAndBirth: 'الاسم وتاريخ الميلاد',
  phone: 'رقم الجوال نفسه',
} as const;

export interface Duplicate {
  id: string;
  fileNo: string;
  name: string;
  phone: string | null;
  birthDate: string | null;
  reasons: (keyof typeof REASONS)[];
}

export interface MergeSide {
  id: string;
  fileNo: string;
  name: string;
  phone: string | null;
  nationalId: string | null;
  birthDate: string | null;
  gender: 'male' | 'female' | null;
  address: string | null;
  emergencyContact: string | null;
  bloodGroup: string | null;
  insurance: { insurer: string; memberNo: string | null; policyExpiry: string | null } | null;
  verifiedGroup: string | null;
  counts: Record<string, number>;
}

export interface MergePreview {
  kept: MergeSide;
  merged: MergeSide;
  choose: MergeField[];
  confirm: Confirmable[];
  combined: { allergies: string | null; chronic: string | null; medicalNotes: string | null };
  blocks: { code: string; detail?: string }[];
  warnings: string[];
  version: string;
}

export interface MergeRecord {
  fileNo: string;
  into: string;
  reason: string;
  by: string | null;
  at: string;
  moved: Record<string, number>;
  before: { merged: Record<string, unknown>; kept: Record<string, unknown> };
}

/** One field of one file as it is read; `t` translates the fixed words. */
export function mergeValue(
  side: Pick<MergeSide, MergeField>,
  field: MergeField,
  t: (s: string) => string,
): string {
  if (field === 'insurance') {
    const i = side.insurance;
    return i ? [i.insurer, i.memberNo, i.policyExpiry].filter(Boolean).join(' · ') : '';
  }
  if (field === 'gender') return side.gender ? t(GENDER[side.gender]) : '';
  return side[field] ?? '';
}
