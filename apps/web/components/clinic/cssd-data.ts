export const SET_STATE = {
  dirty: { text: 'متسخ', tone: 'is-bad' },
  washed: { text: 'مغسول', tone: 'is-warn' },
  packed: { text: 'مغلّف', tone: 'is-warn' },
  in_load: { text: 'داخل دورة تعقيم', tone: 'is-info' },
  sterile: { text: 'معقّم', tone: 'is-ok' },
  issued: { text: 'صُرف', tone: 'is-info' },
  used: { text: 'استُخدم', tone: 'is-warn' },
} as const;
export const LOAD_STATUS = {
  running: { text: 'بانتظار نتيجة الدورة', tone: 'is-warn' },
  passed: { text: 'ناجحة', tone: 'is-ok' },
  failed: { text: 'فاشلة', tone: 'is-bad' },
} as const;
/** Why a set may not be given out, as the server names it. */
export const BLOCKED = {
  SET_NOT_STERILE: 'غير معقّم',
  LOAD_FAILED: 'دورة تعقيمه فاشلة: لا يُفتح',
  BIOLOGICAL_PENDING: 'بانتظار نتيجة المؤشر الحيوي',
  STERILITY_EXPIRED: 'انتهت صلاحية تعقيمه',
} as const;

export interface SetRow {
  id: string;
  code: string;
  name: string;
  contents: string;
  place: string | null;
  sterileDays: number;
  isActive: boolean;
  state: keyof typeof SET_STATE;
  sterileUntil: string | null;
  loadId: string | null;
  cycle: number | null;
  blocked: keyof typeof BLOCKED | null;
  /** Where it is out now; in the list only. */
  use?: { id: string; ward: string | null; patient: string | null; fileNo: string | null } | null;
}

/** «معقّم» is said of a set on the shelf that nothing blocks, and of no other. */
export const sterileNow = (s: Pick<SetRow, 'state' | 'blocked'>): boolean =>
  s.state === 'sterile' && !s.blocked;
export interface Sterilizer {
  id: string;
  name: string;
  place: string | null;
  biologicalRequired: boolean;
  isActive: boolean;
}
export interface LoadRow {
  id: string;
  sterilizer: string;
  cycleNo: number;
  date: string;
  programme: string;
  status: keyof typeof LOAD_STATUS;
  biologicalRequired: boolean;
  biologicalPass: boolean | null;
}
export interface SetUse {
  id: string;
  setId: string;
  set: string;
  cycle: number;
  failed: boolean;
  ward: string | null;
  operation: {
    id: string;
    date: string;
    name: string | null;
    patient: string;
    fileNo: string;
  } | null;
  issuedAt: string;
  issuedBy: string | null;
  usedAt: string | null;
  usedBy: string | null;
  returnedUnused: boolean;
  open: boolean;
}
export interface SetFile extends SetRow {
  uses: SetUse[];
  loads: LoadRow[];
}
export interface LoadFile extends LoadRow {
  operator: string | null;
  temperature: string | null;
  minutes: number | null;
  pressureKpa: number | null;
  physicalPass: boolean | null;
  chemicalPass: boolean | null;
  resultBy: string | null;
  resultAt: string | null;
  biologicalBy: string | null;
  biologicalAt: string | null;
  recalledByOther?: boolean;
  recalled?: LoadRow[];
  sets: SetRow[];
  uses: SetUse[];
}
export interface OperationOption {
  id: string;
  date: string;
  startMinute: number | null;
  room: string | null;
  patient: string;
  fileNo: string;
}
export type OperationSet = SetUse & { name: string; problem: keyof typeof BLOCKED | null };
