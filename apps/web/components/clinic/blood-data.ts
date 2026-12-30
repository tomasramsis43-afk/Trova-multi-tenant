export const COMPONENT = {
  whole_blood: 'دم كامل',
  packed_red_cells: 'كريات دم حمراء مركزة',
  plasma: 'بلازما طازجة مجمدة',
  platelets: 'صفائح دموية',
  cryoprecipitate: 'راسب مجمد (كرايو)',
} as const;
export const URGENCY = { routine: 'عادي', urgent: 'عاجل', emergency: 'طارئ' } as const;
export const SCREENS = {
  hivPositive: 'فيروس نقص المناعة (HIV)',
  hbvPositive: 'التهاب الكبد ب',
  hcvPositive: 'التهاب الكبد ج',
  syphilisPositive: 'الزهري',
  malariaPositive: 'الملاريا',
} as const;
export const SCREENING = {
  pending: { text: 'لم يُسجَّل الفحص', tone: 'is-warn' },
  negative: { text: 'الفحص سلبي', tone: 'is-ok' },
  positive: { text: 'الفحص إيجابي', tone: 'is-bad' },
} as const;
export const UNIT_STATUS = {
  stock: { text: 'في المخزون', tone: 'is-info' },
  issued: { text: 'صُرفت', tone: 'is-warn' },
  transfused: { text: 'نُقلت إلى مريض', tone: 'is-ok' },
  discarded: { text: 'أُتلفت', tone: 'is-bad' },
} as const;
export const ALLOCATION = {
  reserved: { text: 'محجوزة', tone: 'is-info' },
  issued: { text: 'صُرفت', tone: 'is-warn' },
  running: { text: 'قيد النقل', tone: 'is-warn' },
  transfused: { text: 'اكتمل النقل', tone: 'is-ok' },
  returned: { text: 'أُعيدت', tone: '' },
  released: { text: 'أُلغي الحجز', tone: '' },
} as const;
export const QUESTIONS = {
  feels_well: 'يشعر بصحة جيدة اليوم',
  age_ok: 'العمر ضمن الحد المسموح للتبرع',
  weight_ok: 'الوزن 50 كجم أو أكثر',
  hemoglobin_ok: 'نسبة الهيموغلوبين مقبولة',
  no_recent_illness: 'لا حمى ولا مضادات حيوية مؤخرًا',
  no_risk_exposure: 'لا تعرّض لمخاطر العدوى (وخز، حجامة، وشم)',
  not_pregnant: 'لا حمل ولا رضاعة، أو لا ينطبق',
} as const;
export const BEDSIDE = {
  patient_identity: 'هوية المريض مطابقة: الاسم ورقم الملف',
  request: 'طلب الدم ونوع المكوّن مطابقان',
  unit_number: 'رقم الوحدة مطابق للملصق وإذن الصرف',
  blood_group: 'فصيلة الوحدة متوافقة مع فصيلة المريض',
  expiry: 'الوحدة سارية وسليمة المظهر',
} as const;

export type Component = keyof typeof COMPONENT;
export type Abo = 'O' | 'A' | 'B' | 'AB';
export interface Group {
  abo: Abo;
  rhPositive: boolean;
}
export const groupName = (g: Group): string => `${g.abo}${g.rhPositive ? '+' : '-'}`;

export interface Unit extends Group {
  id: string;
  unitNo: string;
  component: Component;
  volumeMl: number;
  collectedOn: string;
  expiresOn: string;
  expired: boolean;
  place: string;
  status: keyof typeof UNIT_STATUS;
  screening: keyof typeof SCREENING;
  /** Positive itself, or another unit of its donor is. */
  barred?: boolean;
}
export interface Stock {
  rows: (Group & { component: Component; available: number; reserved: number; expiring: number })[];
  unscreened: number;
  discard: number;
}
export interface RequestRow {
  id: string;
  number: string;
  patient: string;
  fileNo: string;
  component: Component;
  units: number;
  urgency: keyof typeof URGENCY;
  at: string;
  cancelled: boolean;
  reserved: number;
  issued: number;
  running: number;
  pending?: number;
}
export interface Vitals {
  temperature: string;
  pulse: number;
  bp: string;
}
export interface Allocation {
  id: string;
  unit: Unit;
  compatible: boolean | null;
  testedBy: string | null;
  reservedUntil: string | null;
  state: keyof typeof ALLOCATION;
  emergency: boolean;
  outdated?: boolean;
  issuedAt: string | null;
  issuedBy: string | null;
  collectedBy: string | null;
  returnNote: string | null;
  returnedBy: string | null;
  checkedBy: string | null;
  checkedByMe: boolean;
  secondBy: string | null;
  startedAt: string | null;
  pre: Vitals | null;
  endedAt: string | null;
  endedBy: string | null;
  post: Vitals | null;
  endNote: string | null;
  reaction: string | null;
  incidentId: string | null;
  billed: boolean;
}
export interface BloodRequest {
  id: string;
  number: string;
  at: string;
  by: string | null;
  branch: string;
  component: Component;
  units: number;
  urgency: keyof typeof URGENCY;
  reason: string;
  cancelReason: string | null;
  cancelled: boolean;
  emergency: { reason: string; by: string | null; at: string; expired?: boolean } | null;
  patient: {
    id: string;
    name: string;
    fileNo: string;
    birthDate: string | null;
    gender: 'male' | 'female' | null;
    group: Group | null;
  };
  bed: string | null;
  operation: { id: string; name: string; date: string } | null;
  emergencyNo: number | null;
  candidates: (Unit & { matches: boolean; emergency: boolean })[];
  services: { id: string; name: string; price: string }[];
  allocations: Allocation[];
}
export interface PatientBlood {
  name: string;
  fileNo: string;
  groups: (Group & { note: string | null; by: string | null; at: string })[];
  requests: {
    id: string;
    number: string;
    component: Component;
    units: number;
    urgency: keyof typeof URGENCY;
    cancelled: boolean;
    at: string;
  }[];
  branches: { id: string; nameAr: string }[];
  links: {
    admissions: { id: string; branchId: string }[];
    operations: { id: string; admissionId: string; branchId: string; date: string; name: string }[];
    emergencies: { id: string; branchId: string; caseNo: number }[];
  };
}
export interface Recipient {
  unitNo: string;
  requestId: string;
  request: string;
  patient: string;
  fileNo: string;
  state: 'issued' | 'running' | 'transfused';
}
export interface UnitFile extends Unit {
  recipients?: Recipient[];
  sourceName: string | null;
  donor: { id: string; number: string; name: string } | null;
  results: Record<keyof typeof SCREENS, boolean | null>;
  screenedBy: string | null;
  screenedAt: string | null;
  discardReason: string | null;
  discardedBy: string | null;
  discardedAt: string | null;
  createdBy: string | null;
  history: {
    requestId: string;
    request: string;
    patient: string;
    fileNo: string;
    compatible: boolean | null;
    issuedAt: string | null;
    returnedAt: string | null;
    startedAt: string | null;
    reaction: boolean;
  }[];
}
export interface DonorRow {
  id: string;
  number: string;
  name: string;
  phone: string | null;
  lastDonation: string | null;
}
export interface Donor {
  id: string;
  number: string;
  name: string;
  phone: string | null;
  nationalId: string | null;
  birthDate: string | null;
  gender: 'male' | 'female' | null;
  today: string;
  blocked: boolean;
  donations: {
    id: string;
    date: string;
    accepted: boolean;
    note: string | null;
    refused: (keyof typeof QUESTIONS)[];
    units: Unit[];
  }[];
}
