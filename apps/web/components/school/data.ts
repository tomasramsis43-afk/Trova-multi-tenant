import { journeyOf } from '../../lib/journey';

export const SCHOOL = '/v1/school';

export interface Options {
  currency: string;
  branches: {
    id: string;
    nameAr: string;
    accounts: { id: string; code: string; nameAr: string }[];
  }[];
  taxCodes: { id: string; nameAr: string; rate: string }[];
}
export interface Group {
  id: string;
  branchId: string;
  name: string;
  level: string | null;
  teacher: string | null;
  teacherId: string | null;
  /** 'bus' is a transport route; its driver's name is in `teacher`. */
  kind: 'class' | 'bus';
  plate: string | null;
  driverPhone: string | null;
  /** Null for who may not see money. */
  fee: string | null;
  startsOn: string;
  endsOn: string | null;
  capacity: number | null;
  isActive: boolean;
}
export interface GroupRow extends Group {
  students: number;
  running: boolean;
  attendanceToday: boolean;
}
export interface GroupDetail extends Group {
  enrollments: {
    id: string;
    studentId: string;
    student: string;
    number: string;
    status: 'active' | 'withdrawn';
    /** A route's riders only. */
    pickup?: string | null;
    phone?: string | null;
  }[];
}
export interface Student {
  id: string;
  name: string;
  customerId: string;
  payer: string;
  phone: string | null;
  idNumber: string | null;
  birthDate: string | null;
  notes: string | null;
  isActive: boolean;
}
export interface Installment {
  id: string;
  seq: number;
  dueDate: string;
  amount: string;
  paid: string;
  open: string;
  invoiceId: string | null;
  cancelled: boolean;
}
export interface Enrollment {
  id: string;
  number: string;
  branchId: string;
  studentId: string;
  student: string;
  groupId: string;
  group: string;
  customerId: string;
  payer: string;
  phone: string | null;
  date: string;
  total: string;
  discount: string;
  status: 'active' | 'withdrawn';
  withdrawnOn: string | null;
  installments: Installment[];
}
export interface DueRow {
  id: string;
  enrollmentId: string;
  branchId: string;
  student: string;
  group: string;
  payer: string;
  phone: string | null;
  seq: number;
  dueDate: string;
  amount: string;
  open: string;
  overdue: boolean;
}
export interface FeeReportRow {
  id: string;
  name: string;
  agreed: string;
  collected: string;
  open: string;
  overdue: string;
}
export type Mark = 'present' | 'absent' | 'late' | 'excused';
export const MARKS: Record<Mark, string> = {
  present: 'حاضر',
  absent: 'غائب',
  late: 'متأخر',
  excused: 'بعذر',
};
export interface Sheet {
  date: string;
  students: { enrollmentId: string; student: string; status: Mark | null }[];
}
export interface Grades {
  assessments: {
    id: string;
    title: string;
    subject: string | null;
    maxScore: string;
    date: string;
  }[];
  students: { enrollmentId: string; student: string; scores: Record<string, string> }[];
}
export interface StudentRecord {
  id: string;
  name: string;
  enrollments: {
    id: string;
    number: string;
    group: string;
    kind: 'class' | 'bus';
    status: 'active' | 'withdrawn';
    date: string;
    attendance: Partial<Record<Mark, number>>;
    scores: { title: string; score: string; maxScore: string }[];
  }[];
}

export interface Subject {
  id: string;
  name: string;
  isActive: boolean;
}
export interface Teachers {
  teachers: {
    id: string;
    name: string;
    isActive: boolean;
    /** Only for who manages the school. */
    userId?: string | null;
    user?: string | null;
  }[];
  members: { userId: string; email: string }[];
}
export interface Period {
  id: string;
  groupId: string;
  group: string;
  subjectId: string;
  subject: string;
  teacherId: string | null;
  teacher: string | null;
  /** 0 is Sunday. */
  weekday: number;
  starts: string;
  ends: string;
  room: string | null;
}
export const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export interface Settings {
  siblingDiscount: string;
  excellentFrom: number;
  veryGoodFrom: number;
  goodFrom: number;
  passFrom: number;
}
export interface SiblingDiscount {
  names: string[];
  percent: string;
  discount: string;
}
export interface Family {
  customerId: string;
  name: string;
  phone: string | null;
  students: { id: string; name: string }[];
  enrollments: {
    id: string;
    number: string;
    studentId: string;
    student: string;
    group: string;
    status: 'active' | 'withdrawn';
    discount: string;
    installments: Installment[];
  }[];
  totals: { agreed: string; paid: string; open: string };
}
export interface Certificate {
  student: string;
  group: string;
  level: string | null;
  startsOn: string;
  endsOn: string | null;
  number: string;
  subjects: { subject: string | null; score: string; max: string; percent: number; mark: string }[];
  total: { score: string; max: string; percent: number; mark: string } | null;
  attendance: Partial<Record<Mark, number>>;
}

const TRAINING_WORDS = {
  groups: 'الدورات',
  group: 'دورة',
  newGroup: 'دورة جديدة',
  groupName: 'اسم الدورة',
  level: 'المستوى (اختياري)',
  teacher: 'المدرب (اختياري)',
  students: 'المتدربون',
  student: 'متدرب',
  newStudent: 'متدرب جديد',
  payer: 'المسدد (العميل)',
  enroll: 'تسجيل متدرب',
  classTeacher: 'مدرب الدورة (اختياري)',
  periodTeacher: 'المدرب (اختياري)',
  teachers: 'المدربون',
  newTeacher: 'مدرب جديد',
  teacherName: 'اسم المدرب',
  staff: 'المواد والمدربون',
};
const SCHOOL_WORDS = {
  groups: 'الفصول',
  group: 'فصل',
  newGroup: 'فصل جديد',
  groupName: 'اسم الفصل',
  level: 'الصف (اختياري)',
  teacher: 'معلم الفصل (اختياري)',
  students: 'الطلاب',
  student: 'طالب',
  newStudent: 'طالب جديد',
  payer: 'ولي الأمر (العميل)',
  enroll: 'تسجيل طالب',
  classTeacher: 'معلم الفصل (اختياري)',
  periodTeacher: 'المعلم (اختياري)',
  teachers: 'المعلمون',
  newTeacher: 'معلم جديد',
  teacherName: 'اسم المعلم',
  staff: 'المواد والمعلمون',
};

/** A school and a training center use different words for the same things. */
export const words = (sector: string | null | undefined) =>
  journeyOf(sector)?.training ? TRAINING_WORDS : SCHOOL_WORDS;

export interface Message {
  id: string;
  direction: 'out' | 'in';
  customerId: string | null;
  guardian: string | null;
  group: string | null;
  body: string;
  at: string;
  read: boolean;
}
export interface Inbox {
  unread: number;
  messages: Message[];
}
