export type Team = 'nursing' | 'doctors';
export type Severity = 'stable' | 'watch' | 'critical';

export const TEAM: Record<Team, string> = { nursing: 'التمريض', doctors: 'الأطباء' };
export const SEVERITY: Record<Severity, { text: string; tone: string }> = {
  stable: { text: 'مستقر', tone: 'is-ok' },
  watch: { text: 'يحتاج إلى متابعة', tone: 'is-warn' },
  critical: { text: 'حرج', tone: 'is-bad' },
};
export const HANDOVER_STATUS = {
  draft: { text: 'مسودة', tone: '' },
  handed_over: { text: 'بانتظار الاستلام', tone: 'is-warn' },
  received: { text: 'مستلمة', tone: 'is-ok' },
} as const;

export interface Ward {
  branchId: string;
  branch: string;
  /** Null: the emergency observation beds. */
  ward: string | null;
}
export interface HandoverRow {
  id: string;
  branch: string;
  ward: string | null;
  team: Team;
  shift: string;
  date: string;
  minute: number;
  status: keyof typeof HANDOVER_STATUS;
  writer: string | null;
  receiver: string | null;
}
export interface Task {
  id: string;
  text: string;
  dueAt: string | null;
  doneAt: string | null;
  doneBy: string | null;
}
export interface HandoverPatient {
  rowId: string;
  admissionId: string | null;
  emergencyId: string | null;
  departed: boolean;
  auto: {
    patient: { name: string; fileNo: string };
    bed: string | null;
    doctor: string | null;
    reason: string | null;
    diagnoses: string[];
    allergies: string | null;
    triage: number | null;
    vitals: {
      at: string;
      bp: string | null;
      pulse: number | null;
      temperature: number | null;
      oxygen: number | null;
      respiration: number | null;
      score: number | null;
      risk: 'low' | 'low_medium' | 'medium' | 'high' | null;
    } | null;
    meds: {
      drug: string;
      dose: string;
      route: string;
      late: number;
      next: string | null;
    }[];
    pendingTests: string[];
    critical: string[];
    operations: { name: string; date: string; startMinute: number | null; status: string }[];
    referrals: { kind: string; urgency: string; to: string; status: string }[];
  };
  situation: string | null;
  severity: Severity | null;
  newTasks: { text: string; dueAt: string | null }[];
  tasks: Task[];
}
export interface Handover extends HandoverRow {
  handedAt: string | null;
  receivedAt: string | null;
  receiveNote: string | null;
  notListed: number;
  patients: HandoverPatient[];
  addenda: { text: string; at: string; by: string | null }[];
  can: { edit: boolean; takeOver: boolean; receive: boolean; addend: boolean; tick: boolean };
}
