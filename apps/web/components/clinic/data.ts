'use client';

import { api, ApiError } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { useLoad } from '../purchases/common';

export const CLN = '/v1/clinic';

/** Null for a server that does not have the route (404); any other failure stays a failure. */
export function orAbsent<T>(request: Promise<T>): Promise<T | 'absent'> {
  return request.catch((err: unknown) => {
    if (err instanceof ApiError && err.status === 404) return 'absent' as const;
    throw err;
  });
}

export type AppointmentStatus = 'booked' | 'arrived' | 'in_room' | 'done' | 'cancelled' | 'no_show';

export const STATUS: Record<AppointmentStatus, { text: string; tone: string }> = {
  booked: { text: 'محجوز', tone: '' },
  arrived: { text: 'في الانتظار', tone: 'is-warn' },
  in_room: { text: 'عند الطبيب', tone: 'is-info' },
  done: { text: 'انتهى', tone: 'is-ok' },
  cancelled: { text: 'ملغى', tone: 'is-bad' },
  no_show: { text: 'لم يحضر', tone: 'is-bad' },
};

export const GENDER: Record<'male' | 'female', string> = { male: 'ذكر', female: 'أنثى' };

export interface Department {
  id: string;
  name: string;
  isActive: boolean;
  branch: { id: string; name: string };
}
export interface Doctor {
  id: string;
  name: string;
  department: { id: string; name: string };
  userId: string | null;
  login: string | null;
  specialty: string | null;
  phone: string | null;
  fee: string | null;
  slotMinutes: number;
  /** Absent from a server without the call screen. */
  room?: string | null;
  isActive: boolean;
}
export interface Appointment {
  id: string;
  startMinute: number | null;
  duration: number;
  queueNo: number;
  status: AppointmentStatus;
  followUp: boolean;
  reason: string | null;
  arrivedAt: string | null;
  /** Absent from a server without the call screen. */
  calledAt?: string | null;
  paid: boolean;
  testsDue: boolean;
  doctor: { id: string; name: string };
  patient: {
    id: string;
    fileNo: string;
    name: string;
    phone: string | null;
    hasAllergy: boolean | null;
  };
}
export interface Slots {
  /** False: no working hours were entered, so any time is taken. */
  scheduled: boolean;
  away: boolean;
  slots: number[];
  next: string | null;
}
export interface Absence {
  id: string;
  from: string;
  to: string;
  startMinute: number | null;
  endMinute: number | null;
}
export interface Schedule {
  hours: { weekday: number; startMinute: number; endMinute: number }[];
  absences: Absence[];
}
export interface AbsenceMade {
  id: string;
  /** How many appointments it hits; `affected` names them for who may see appointments. */
  count: number;
  affected: {
    id: string;
    date: string;
    startMinute: number | null;
    patient: { name: string; phone: string | null };
  }[];
}
export interface PatientRow {
  id: string;
  fileNo: string;
  name: string;
  phone: string | null;
  birthDate: string | null;
  gender: 'male' | 'female' | null;
  isActive: boolean;
}
export interface Medical {
  bloodGroup: string | null;
  allergies: string | null;
  chronic: string | null;
  medicalNotes: string | null;
}
export interface Patient extends PatientRow {
  /** Set on a file merged into another; absent from a server without merging. */
  mergedInto?: { id: string; fileNo: string } | null;
  mergedFiles?: string[];
  /** The version of the file; absent from a server that does not check it. */
  updatedAt?: string;
  nationalId: string | null;
  address: string | null;
  emergencyContact: string | null;
  medical: Medical | null;
  insurance: {
    insurerId: string;
    insurer: string;
    memberNo: string | null;
    copayPercent: number | null;
    policyExpiry: string | null;
  } | null;
  appointments: {
    id: string;
    date: string;
    startMinute: number | null;
    status: AppointmentStatus;
    followUp: boolean;
    emergency: boolean;
    doctor: string;
    diagnosis: string | null;
    diagnoses?: { code: string | null; name: string }[];
  }[];
}

export interface RxLine {
  drug: string;
  dose: string | null;
  frequency: string | null;
  duration: string | null;
  note: string | null;
  id?: string;
  /** The pharmacy's medicine and how much of it. */
  itemId?: string | null;
  qty?: string | null;
  allergyAck?: boolean;
  /** How much of it the pharmacy has handed over. */
  state?: 'none' | 'partial' | 'done';
}
export interface VisitNote {
  updatedAt: string | null;
  bpSystolic: number | null;
  bpDiastolic: number | null;
  pulse: number | null;
  temperature: number | null;
  weight: number | null;
  height: number | null;
  oxygen: number | null;
  complaint: string | null;
  diagnosis: string | null;
  notes: string | null;
  followUpDate: string | null;
  lines: RxLine[];
  /** Left out of a save, they stay as they are. */
  diagnoses?: Diagnosis[];
}
export interface Diagnosis {
  code: string | null;
  name: string;
  kind: 'principal' | 'secondary';
  certainty: 'confirmed' | 'provisional';
}
export type Condition =
  'improved' | 'recovered' | 'unchanged' | 'against_advice' | 'transferred' | 'deceased';
export const CONDITION: Record<Condition, string> = {
  improved: 'تحسنت الحالة',
  recovered: 'شُفي',
  unchanged: 'لم تتغير الحالة',
  against_advice: 'خروج على غير المشورة الطبية',
  transferred: 'محوَّل إلى منشأة أخرى',
  deceased: 'متوفى',
};
/** Nobody to see again, and no rest to prescribe. */
export const noReturn = (c: string) => c === 'deceased' || c === 'against_advice';
export interface ReportRow {
  id: string;
  number: number;
  kind: 'medical' | 'discharge';
  issuedDay: string;
  doctor: string;
  cancelled: boolean;
  cancelReason: string | null;
}
export interface ReportDraft {
  recipient: string;
  complaint: string | null;
  diagnoses: Diagnosis[];
  details: string | null;
  operations: string | null;
  condition: Condition | null;
  instructions: string | null;
  medicines: string | null;
  followUpDate: string | null;
}
export interface MedicalReport {
  id: string;
  number: number;
  kind: 'medical' | 'discharge';
  recipient: string;
  purpose: string | null;
  restDays: number | null;
  restFrom: string | null;
  cancelled: boolean;
  cancelReason: string | null;
  body: Omit<ReportDraft, 'recipient'> & {
    patient: {
      name: string;
      fileNo: string;
      nationalId: string | null;
      age: number | null;
      gender: 'male' | 'female' | null;
    };
    doctor: { name: string; specialty: string | null };
    visitDate: string | null;
    admittedDay: string | null;
    dischargedDay: string | null;
    issuedDay: string;
  };
}
export type Arrival = 'walk_in' | 'ambulance' | 'police' | 'transfer';
export type Outcome = 'discharged' | 'admitted' | 'transferred' | 'left' | 'deceased';
export type Consciousness = 'alert' | 'voice' | 'pain' | 'unresponsive';
export interface Triage {
  level: number;
  at: string;
  /** The rest is missing for who may not see vital signs. */
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  pulse?: number | null;
  temperature?: number | null;
  oxygen?: number | null;
  respiration?: number | null;
  pain?: number | null;
  consciousness?: Consciousness | null;
  note?: string | null;
}
export interface Emergency {
  id: string;
  caseNo: number;
  status: 'waiting' | 'treating' | 'closed' | 'cancelled';
  outcome: Outcome | null;
  arrival: Arrival;
  level: number | null;
  complaint: string | null;
  createdAt: string;
  treatedAt: string | null;
  closedAt: string | null;
  triagedAt: string | null;
  vitals: Triage | null;
  patient: {
    id: string;
    fileNo: string;
    name: string;
    gender: 'male' | 'female' | null;
    birthDate: string | null;
    phone: string | null;
    hasAllergy: boolean | null;
  };
  doctor: { id: string; name: string } | null;
  /** The signed-in user is the doctor of this case. */
  mine: boolean;
  bookingId: string | null;
  feePaid: boolean;
  feeDue: boolean;
  testsDue: boolean;
}
export interface EmergencyFile extends Emergency {
  companionName: string | null;
  companionPhone: string | null;
  transferredTo: string | null;
  closingNote: string | null;
  admissionId: string | null;
  triages: (Triage & { id: string; by: string })[];
}
export interface Service {
  id: string;
  name: string;
  price: string;
  at: string;
  billed: boolean;
}

export interface VisitFile {
  appointment: {
    id: string;
    date: string;
    status: AppointmentStatus;
    reason: string | null;
    doctor: string;
  };
  patient: {
    id: string;
    fileNo: string;
    name: string;
    birthDate: string | null;
    gender: 'male' | 'female' | null;
    allergies: string | null;
    chronic: string | null;
  };
  visit: VisitNote | null;
  /** The emergency case this visit belongs to. */
  emergency?: {
    id: string;
    caseNo: number;
    complaint: string | null;
    triage: Triage | null;
  } | null;
}
export interface FeePreview {
  patient: string;
  doctor: string;
  fee: string;
  fixed: boolean;
  collected: boolean;
  resend: boolean;
  policy: {
    insurer: string;
    memberNo: string | null;
    percent: number;
    max: string | null;
    expired: boolean;
    /** The contract was not running on the day of the visit. Absent from an older server. */
    ended?: boolean;
  } | null;
  /** The bill under the contract, priced by the server. Absent from an older server. */
  bill?: (Bill & { list: string; notCovered: boolean }) | null;
  accounts: { id: string; code: string; nameAr: string }[];
}
export interface BillingSettings {
  serviceItemId: string | null;
  taxCodeId: string | null;
  emergencyFee: string | null;
  items: { id: string; nameAr: string }[];
  taxCodes: { id: string; nameAr: string }[];
}

export interface Insurer {
  id: string;
  name: string;
  copayPercent: number;
  copayMax: string | null;
  isActive: boolean;
  /** The contract's fields: absent from an older server. */
  approvalAbove?: string | null;
  contractNo?: string | null;
  contractFrom?: string | null;
  contractTo?: string | null;
}
export interface Claim {
  id: string;
  kind: 'visit' | 'tests' | 'stay';
  date: string;
  insurer: string;
  patient: string;
  fileNo: string;
  memberNo: string | null;
  approvalNo: string | null;
  doctor: string;
  invoiceId: string;
  invoice: string | null;
  amount: string;
  patientShare: string;
  owed: string;
  status: 'open' | 'paid' | 'cancelled';
}

/** `service` is a priced treatment (suturing, dressing): billed like a test, with no result. */
export type TestKind = 'lab' | 'imaging' | 'service';
export const KIND: Record<TestKind, string> = {
  lab: 'تحليل',
  imaging: 'أشعة',
  service: 'خدمة علاجية',
};
export interface ClinicTest {
  id: string;
  name: string;
  kind: TestKind;
  price: string;
  isActive: boolean;
  /** How many measurements it reports. */
  items: number;
}
export type ResultFlag = 'normal' | 'low' | 'high' | 'critical_low' | 'critical_high' | 'abnormal';
export interface Bounds {
  low: string | null;
  high: string | null;
  criticalLow: string | null;
  criticalHigh: string | null;
}
export interface ResultLine {
  name: string;
  unit: string | null;
  value: string;
  low: string | null;
  high: string | null;
  normalText: string | null;
  flag: ResultFlag | null;
}
export interface Order {
  id: string;
  name: string;
  kind: TestKind;
  status: 'requested' | 'done' | 'cancelled';
  requestedAt: string;
  doctor: string;
  /** Ward and bed of an order made during a stay; `inpatient` while the patient is still in. */
  bed?: string | null;
  inpatient?: boolean;
  sampleNo: number | null;
  sampledAt: string | null;
  result: string | null;
  resultAt: string | null;
  verifiedAt: string | null;
  correctedAt: string | null;
  critical: boolean;
}
/** An order as the doctor's side reads it. */
export interface OrderResult extends Order {
  lines: ResultLine[];
  criticalSeenAt: string | null;
  attachments: number;
}
export interface QueuedOrder extends Order {
  patient: string;
  fileNo: string;
  sampleRejected: string | null;
}
export interface OrderItem {
  id: string;
  name: string;
  unit: string | null;
  kind: 'number' | 'text';
  normalText: string | null;
  range: Bounds | null;
  previous: { value: string; at: string } | null;
}
/** One order with what is needed to fill and to print it. */
export interface OrderDetail extends Order {
  patient: {
    name: string;
    fileNo: string;
    gender: 'male' | 'female' | null;
    ageDays: number | null;
  };
  sampleRejected: string | null;
  verifiedBy: string | null;
  criticalSeenAt: string | null;
  lines: ResultLine[];
  items: OrderItem[];
}
export interface ItemRange extends Bounds {
  gender: 'male' | 'female' | null;
  minDays: number | null;
  maxDays: number | null;
}
export interface TestItem {
  id: string;
  name: string;
  unit: string | null;
  kind: 'number' | 'text';
  normalText: string | null;
  ranges: ItemRange[];
}
export interface TestsFee {
  patient: string;
  count: number;
  content: 'tests' | 'services' | 'both';
  total: string;
  /** The patient's share if the tests go to the insurer. */
  insurance: { insurer: string; share: string; bill?: Bill } | null;
  refused?: Refusal | null;
  accounts: { id: string; code: string; nameAr: string }[];
}

export interface Bed {
  id: string;
  ward: string;
  name: string;
  branch: { id: string; name: string };
  dailyPrice: string;
  isActive: boolean;
  taken: boolean;
  occupant: {
    admissionId: string;
    patient: string;
    fileNo: string;
    doctor: string;
    since: string;
    watch?: Watch | null;
  } | null;
}
export interface Procedure {
  id: string;
  name: string;
  price: string;
  isActive: boolean;
}
export interface AdmissionRow {
  id: string;
  patient: string;
  fileNo: string;
  doctor: string;
  bed: string;
  admittedDay: string;
  dischargedDay: string | null;
  due: boolean;
  total: string | null;
  adjustable: boolean;
  watch?: Watch | null;
}
export interface Stay {
  id: string;
  status: 'admitted' | 'discharged' | 'cancelled';
  patient: { id: string; name: string; fileNo: string; allergies: string | null };
  doctor: string;
  bed: { id: string; name: string };
  reason: string | null;
  summary: string | null;
  admittedDay: string;
  dischargedDay: string | null;
  watch?: Watch;
  supplies: { id: string; name: string; qty: string; amount: string }[];
  notes: { id: string; text: string; at: string; by: string }[];
  branchId: string;
  operations: {
    id: string;
    name: string;
    surgeon: string;
    date: string;
    startMinute: number | null;
    durationMinutes: number | null;
    room: string | null;
    urgent: boolean;
    status: Exclude<OperationStatus, 'cancelled'>;
    report: string | null;
  }[];
  condition?: Condition | null;
  instructions?: string | null;
  dischargeMeds?: string | null;
  followUpDate?: string | null;
  diagnoses?: { admission: Diagnosis[]; discharge: Diagnosis[] };
}

export type OperationStatus = 'scheduled' | 'in_progress' | 'done' | 'cancelled';
export type Anesthesia =
  'general' | 'spinal' | 'epidural' | 'regional' | 'local' | 'sedation' | 'none';
export type Side = 'left' | 'right' | 'both' | 'na';
export type TeamRole =
  'assistant' | 'anesthetist' | 'scrub_nurse' | 'circulating_nurse' | 'technician' | 'other';
export type Stage = 'sign_in' | 'time_out' | 'sign_out';

export interface Room {
  id: string;
  name: string;
  branch: { id: string; name: string };
  turnoverMinutes: number;
  isActive: boolean;
  outOfServiceNote: string | null;
}
export interface OperationCard {
  id: string;
  admissionId: string;
  date: string;
  startMinute: number | null;
  durationMinutes: number | null;
  status: OperationStatus;
  surgeon: string;
  patient: string;
  fileNo: string;
  /** Null without the right to medical files. */
  medical: {
    name: string;
    anesthesia: Anesthesia | null;
    side: Side | null;
    urgent: boolean;
  } | null;
  /** Null where no consent is asked or written; absent from a server without them. */
  consent?: 'ok' | 'missing' | null;
}
export interface OperationBoard {
  date: string;
  today: string;
  rooms: (Room & { operations: OperationCard[] })[];
  unassigned: OperationCard[];
}
export interface TeamMember {
  role: TeamRole;
  providerId: string | null;
  name: string;
}
export interface OperationFile {
  id: string;
  /** Absent from a server without consents. */
  consent?: {
    required: boolean;
    needed: ('procedure' | 'anesthesia')[];
    missing: ('procedure' | 'anesthesia')[];
    override: {
      doctors: string[];
      reason: string;
      missing: ('procedure' | 'anesthesia')[];
      at: string;
      by: string | null;
    } | null;
  };
  today: string;
  status: OperationStatus;
  name: string;
  procedureId: string;
  surgeon: { id: string; name: string };
  date: string;
  startMinute: number | null;
  durationMinutes: number | null;
  room: { id: string; name: string } | null;
  anesthesia: Anesthesia | null;
  side: Side | null;
  urgent: boolean;
  startedAt: string | null;
  endedAt: string | null;
  cancelReason: string | null;
  report: string | null;
  findings: string | null;
  complications: string | null;
  bloodLossMl: number | null;
  specimens: string | null;
  postop: string | null;
  reportBy: string | null;
  reportAt: string | null;
  patient: {
    id: string;
    name: string;
    fileNo: string;
    allergies: string | null;
    gender: 'male' | 'female' | null;
    birthDate: string | null;
  };
  stay: {
    id: string;
    status: 'admitted' | 'discharged' | 'cancelled';
    admittedDay: string;
    branchId: string;
  };
  bed: string;
  team: TeamMember[];
  checklist: Record<Stage, { key: string; na: boolean }[]>;
  checks: {
    id: string;
    stage: Stage;
    answers: Record<string, 'done' | 'na'>;
    note: string | null;
    by: string;
    at: string;
    current: boolean;
  }[];
  missing: Stage[];
}
export interface SupplyItems {
  warehouses: { id: string; nameAr: string }[];
  items: { id: string; nameAr: string; baseUnit: string; tracking: string }[];
}
export interface StayFee {
  patient: string;
  admittedDay: string;
  dischargedDay: string;
  total: string;
  /** Tests and services inside the bill: how many and how much, never which. */
  orders?: { count: number; total: string } | null;
  deposit: string;
  toPay: string;
  /** Deposit money above the bill, still the patient's. */
  excess: string;
  insurance: {
    insurer: string;
    share: string;
    deposit: string;
    toPay: string;
    excess: string;
    bill?: Bill;
  } | null;
  refused?: Refusal | null;
  accounts: { id: string; code: string; nameAr: string }[];
}

export interface Deposits {
  rows: {
    receiptId: string;
    number: string;
    date: string;
    amount: string;
    left: string;
    reversed: boolean;
  }[];
  accounts: StayFee['accounts'];
}

/** 615 → "10:15". */
/** Several times in one line, each kept whole and in order in Arabic text. */
export const clocks = (minutes: readonly number[]): string =>
  minutes.map((m) => `\u2068${clock(m)}\u2069`).join(' · ');
export const clock = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** "10:15" → 615; null when it is not a time of day. */
export function minutesOf(value: string): number | null {
  const m = value.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function ageOf(birthDate: string | null, on: string): number | null {
  if (!birthDate) return null;
  const years = Number(on.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return on.slice(5) < birthDate.slice(5) ? years - 1 : years;
}

export function useClinicAccess() {
  const { access } = useSession();
  // No clinic route takes a right held for one branch only.
  const may = (p: string) => canCompany(access, `clinic.${p}`);
  return { access, may, writable: access.subscription.writable };
}

export const useDoctors = () => useLoad(() => api<Doctor[]>(`${CLN}/doctors`), '', CLINIC_ERRORS);

export type NewsRisk = 'low' | 'low_medium' | 'medium' | 'high';
export type News =
  | { score: number; risk: NewsRisk; reason: null }
  | { score: null; risk: null; reason: 'incomplete' | 'age_unknown' | 'child' };

/** The latest vital signs and the doses left without a record, for one admitted patient. */
export interface Watch {
  vitals: { at: string; score: number | null; risk: NewsRisk | null } | null;
  overdue: number;
}

export interface Voided {
  at: string;
  by: string;
  reason: string;
}
export interface Vital {
  id: string;
  takenAt: string;
  by: string;
  bpSystolic: number | null;
  bpDiastolic: number | null;
  pulse: number | null;
  temperature: number | null;
  oxygen: number | null;
  respiration: number | null;
  pain: number | null;
  consciousness: Consciousness | null;
  onOxygen: boolean;
  glucose: number | null;
  note: string | null;
  voided: Voided | null;
  news2: News;
}

export type MedRoute =
  'oral' | 'iv' | 'im' | 'sc' | 'sublingual' | 'inhaled' | 'topical' | 'rectal' | 'drops' | 'other';
export type MedKind = 'once' | 'interval' | 'times' | 'prn';
export interface MedOrder {
  id: string;
  itemId: string | null;
  itemName: string | null;
  drug: string;
  dose: string;
  route: MedRoute;
  kind: MedKind;
  everyHours: number | null;
  times: number[];
  startAt: string;
  endAt: string | null;
  maxPerDay: number | null;
  instructions: string | null;
  reason: string | null;
  createdAt: string;
  by: string | null;
  stoppedAt: string | null;
  stoppedBy: string | null;
  stopReason: string | null;
}
export interface MedOrderRow extends MedOrder {
  next: string | null;
  nextLocal: { date: string; minute: number } | null;
  ended: boolean;
}

export type DoseStatus = 'given' | 'held' | 'refused' | 'missed';
export interface Dose {
  id: string;
  dueAt: string | null;
  status: DoseStatus;
  at: string;
  by: string;
  dose: string | null;
  note: string | null;
  voided: Voided | null;
}
export interface Mar {
  date: string;
  /** Today on the company's calendar. */
  today: string;
  orders: (MedOrder & {
    slots: { dueAt: string; minute: number; dose: Dose | null; voided: Dose[]; late: boolean }[];
    prn: (Dose & { minute: number })[];
    running: boolean;
  })[];
}
export interface DueDose {
  admissionId: string;
  ward: string;
  bed: string;
  patient: string;
  fileNo: string;
  allergies: string | null;
  orderId: string;
  drug: string;
  dose: string;
  route: MedRoute;
  dueAt: string;
  date: string;
  minute: number;
  late: boolean;
}
export interface DischargeCheck {
  pendingTests: number;
  tests: { id: string; name: string }[];
  medOrders: number;
  /** A summary was drafted on the stay's file. */
  hasSummary?: boolean;
}

/** Why the contract keeps a bill from the insurer. */
export type Refusal = 'CONTRACT_ENDED' | 'NOT_COVERED' | 'NOTHING_TO_CLAIM';

/** An insured bill under the contract: figures and counts, never names. */
export interface Bill {
  /** The contract changes the bill or waits for an approval: show and send its figures. */
  contract: boolean;
  covered: string;
  uncovered: string;
  uncoveredCount: number;
  share: string;
  patient: string;
  billed: string;
  approval: {
    missing: number;
    exceeded: { approved: string; amount: string } | null;
    emergency: boolean;
  };
}

export type ServiceKind = 'visit' | 'lab' | 'imaging' | 'service' | 'operation' | 'room' | 'supply';
export interface KindRate {
  kind: ServiceKind;
  discountPercent: string;
  covered: boolean;
  copayPercent: number | null;
  needsApproval: boolean;
}
export interface NamedPrice {
  id: string;
  testId: string | null;
  procedureId: string | null;
  providerId: string | null;
  name: string;
  listPrice: string | null;
  price: string | null;
  covered: boolean;
  needsApproval: boolean;
}
export interface Contract {
  rates: KindRate[];
  prices: NamedPrice[];
}

export type ApprovalStatus = 'requested' | 'approved' | 'partial' | 'rejected' | 'cancelled';
export type ApprovalSource = { appointmentId: string } | { admissionId: string };
export interface ApprovalRow {
  id: string;
  number: number;
  status: ApprovalStatus;
  patient: string;
  fileNo: string;
  insurer: string;
  approvalNo: string | null;
  approvedAmount: string | null;
  validTo: string | null;
  requestedAt: string;
  waitingHours: number | null;
  expired: boolean;
  expiring: boolean;
  lines: number;
  approvedLines: number;
  used: boolean;
}
export interface Approval {
  id: string;
  number: number;
  status: ApprovalStatus;
  patient: string;
  fileNo: string;
  birthDate: string | null;
  gender: 'male' | 'female' | null;
  insurer: string;
  contractNo: string | null;
  memberNo: string | null;
  approvalNo: string | null;
  approvedAmount: string | null;
  validFrom: string | null;
  validTo: string | null;
  requestedAt: string;
  repliedAt: string | null;
  sentAt: string | null;
  requestedBy: string | null;
  serviceDay: string;
  stay: boolean;
  used: boolean;
  lines: {
    id: string;
    name: string | null;
    listPrice: string;
    price: string;
    decision: 'pending' | 'approved' | 'rejected';
  }[];
  /** Null for who does not read medical records. */
  medical: {
    doctor: string;
    note: string | null;
    replyNote: string | null;
    cancelReason: string | null;
    diagnoses: { code: string | null; name: string }[];
  } | null;
}
export interface ApprovalDraft {
  insurer: string;
  note: string;
  lines: {
    orderId?: string;
    operationId?: string;
    kind?: 'visit' | 'room';
    name: string;
    listPrice: string;
    price: string;
    covered: boolean;
    needsApproval: boolean;
  }[];
}
