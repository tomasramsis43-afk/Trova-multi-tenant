export type ConsentKind =
  'general' | 'procedure' | 'anesthesia' | 'transfusion' | 'photography' | 'refusal' | 'other';

export const CONSENT_KIND: Record<ConsentKind, string> = {
  general: 'العلاج العام والإدخال',
  procedure: 'إجراء أو عملية',
  anesthesia: 'التخدير أو التهدئة',
  transfusion: 'نقل الدم',
  photography: 'التصوير',
  refusal: 'رفض العلاج',
  other: 'أخرى',
};

export type ConsentStatus = 'prepared' | 'signed' | 'refused' | 'withdrawn' | 'cancelled';

export const CONSENT_STATUS: Record<ConsentStatus, { text: string; tone: string }> = {
  prepared: { text: 'بانتظار التوقيع', tone: 'is-warn' },
  signed: { text: 'موقّع', tone: 'is-ok' },
  refused: { text: 'رفض المريض', tone: 'is-bad' },
  withdrawn: { text: 'مسحوب', tone: 'is-bad' },
  cancelled: { text: 'ملغى', tone: '' },
};

export interface ConsentTemplate {
  id: string;
  kind: ConsentKind;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string | null;
  validityDays: number;
  isActive: boolean;
}

export interface ConsentSetup {
  requireConsent: boolean;
  starters: { kind: ConsentKind; titleAr: string }[];
  rows: ConsentTemplate[];
}

export interface Consent {
  id: string;
  kind: ConsentKind;
  status: ConsentStatus;
  language: 'ar' | 'en';
  form: {
    titleAr: string;
    titleEn: string;
    bodyAr: string;
    bodyEn: string | null;
    validityDays: number;
  };
  details: {
    procedureName: string | null;
    expected: string | null;
    risks: string | null;
    alternatives: string | null;
    refusal: string | null;
    notes: string | null;
    interpreter: string | null;
  };
  doctor: string | null;
  operation: string | null;
  patient: { name: string; fileNo: string; birthDate: string | null; age: number | null };
  /** Who the age asks for, from the server. */
  signers: 'guardian' | 'both' | 'patient' | 'unknown';
  signature: {
    patient: boolean;
    guardian: { name: string; relationship: string; idNumber: string | null } | null;
    reason: string | null;
    witnesses: string[];
    copyRequested: boolean;
    copyGiven: boolean;
  } | null;
  signedAt: string | null;
  validUntil: string | null;
  expired: boolean;
  scanned: boolean;
  preparedBy: string | null;
  createdAt: string;
  recordedBy: string | null;
  withdrawn: { at: string; who: string; reason: string; by: string | null } | null;
  cancelReason: string | null;
}

export type ConsentSource =
  | { patientId: string }
  | { appointmentId: string }
  | { admissionId: string }
  | { operationId: string };
