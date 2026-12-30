export const INCIDENT_TYPE = {
  medication: 'دواء',
  fall: 'سقوط',
  infection: 'عدوى',
  equipment: 'أجهزة ومعدات',
  transfusion: 'نقل دم',
  identification: 'تحديد هوية المريض',
  violence: 'عنف',
  other: 'أخرى',
} as const;
export const INCIDENT_SEVERITY = {
  near_miss: 'كاد أن يقع',
  no_harm: 'وقع دون ضرر',
  minor: 'ضرر بسيط',
  moderate: 'ضرر متوسط',
  severe: 'ضرر جسيم',
  sentinel: 'حدث جسيم (وفاة أو ضرر دائم)',
} as const;
export const INCIDENT_STATUS = {
  new: { text: 'لم يُراجع', tone: 'is-warn' },
  under_review: { text: 'قيد المراجعة', tone: 'is-info' },
  closed: { text: 'مغلق', tone: 'is-ok' },
} as const;
export const INCIDENT_EVENT: Record<string, string> = {
  review: 'مراجعة',
  action_add: 'إضافة إجراء تصحيحي',
  action_done: 'تنفيذ إجراء تصحيحي',
  action_cancel: 'إلغاء إجراء تصحيحي',
  close: 'إغلاق التقرير',
  reopen: 'إعادة فتح التقرير',
};

export type IncidentType = keyof typeof INCIDENT_TYPE;
export type Severity = keyof typeof INCIDENT_SEVERITY;

export interface IncidentRow {
  id: string;
  number: string;
  date: string;
  minute: number;
  branch: string;
  place: string;
  type: IncidentType;
  severity: Severity;
  status: keyof typeof INCIDENT_STATUS;
  mine: boolean;
  assignee: string | null;
  reporter: string | null;
}
export interface Action {
  id: string;
  text: string;
  owner: string | null;
  dueDate: string;
  doneAt: string | null;
  doneBy: string | null;
  doneNote: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}
export interface Incident extends Omit<IncidentRow, 'assignee'> {
  description: string;
  immediateAction: string | null;
  patient: { id: string; name: string; fileNo: string } | null;
  hideReporter: boolean;
  /** Null for the writer of the report: the review is quality's. */
  review: {
    assigneeId: string | null;
    assignee: string | null;
    rootCause: string | null;
    closedAt: string | null;
    closedBy: string | null;
    actions: Action[];
    events: { id: string; kind: string; note: string | null; at: string; by: string | null }[];
  } | null;
}
export interface MyAction {
  id: string;
  incident: string;
  text: string;
  dueDate: string;
}
export interface Member {
  userId: string;
  login: string;
}
