import type { Column, ReportInfo, Row } from './types';

const BASE = { group: 'school', screen: 'school-groups' } as const;

const GROUP: Column = { key: 'name', title: 'الفصل أو الدورة' };
const LEVEL: Column = { key: 'level', title: 'المرحلة' };
const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const STUDENT: Column = {
  key: 'student',
  title: 'الطالب',
  href: (r: Row) => `/school/students/${r.id}`,
};
const GUARDIAN: Column = { key: 'guardian', title: 'ولي الأمر' };
const PHONE: Column = { key: 'phone', title: 'الجوال' };
const OF_GROUP: Column = { ...GROUP, href: (r: Row) => `/school/groups/${r.id}` };

const MARKS: readonly Column[] = [
  { key: 'present', title: 'حاضر', type: 'count' },
  { key: 'late', title: 'حضور متأخر', type: 'count' },
  { key: 'absent', title: 'غائب', type: 'count' },
  { key: 'excused', title: 'غياب بعذر', type: 'count' },
  { key: 'marks', title: 'السجلات', type: 'count' },
  { key: 'rate', title: 'نسبة الحضور', type: 'percent' },
];

const AVERAGE: Column = { key: 'averageShare', title: 'متوسط النسبة المئوية', type: 'percent' };
const HALF: Column = { key: 'half', title: 'نسبة من حقق 50% فأكثر', type: 'percent' };

export const SCHOOL_REPORTS: readonly ReportInfo[] = [
  {
    ...BASE,
    id: 'school-enrollment',
    title: 'الطاقة الاستيعابية والإشغال',
    about:
      'المسجلون حاليًا في كل فصل أو دورة مقارنة بالسعة. نسبة الإشغال الإجمالية للنشطة ذات السعة المحددة فقط.',
    period: 'now',
    bar: 'enrolled',
    figures: [
      { key: 'enrolled', title: 'المسجلون', type: 'count' },
      { key: 'fill', title: 'نسبة الإشغال', type: 'percent' },
    ],
    columns: [
      { key: 'branch', title: 'الفرع' },
      GROUP,
      LEVEL,
      { key: 'teacher', title: 'المعلم أو المدرب' },
      {
        key: 'status',
        title: 'الحالة',
        labels: { running: 'نشط', upcoming: 'لم تبدأ', ended: 'منتهية', closed: 'متوقف' },
      },
      { key: 'capacity', title: 'السعة', type: 'count' },
      { key: 'enrolled', title: 'المسجلون', type: 'count' },
      { key: 'free', title: 'المقاعد الشاغرة', type: 'count' },
      { key: 'fill', title: 'نسبة الإشغال', type: 'percent' },
    ],
  },
  {
    ...BASE,
    id: 'school-movement',
    title: 'حركة التسجيل والانسحاب',
    about: 'التسجيلات القائمة أول الفترة، والجديدة، والمنسحبة، والقائمة آخرها لكل فصل أو دورة.',
    period: 'range',
    bar: 'joined',
    columns: [
      GROUP,
      LEVEL,
      { key: 'start', title: 'أول الفترة', type: 'count' },
      { key: 'joined', title: 'تسجيلات جديدة', type: 'count' },
      { key: 'left', title: 'انسحابات', type: 'count' },
      { key: 'end', title: 'آخر الفترة', type: 'count' },
    ],
  },
  {
    ...BASE,
    id: 'school-ages',
    title: 'الطلاب حسب المرحلة والعمر',
    about:
      'الطلاب المسجلون حاليًا في كل مرحلة حسب أعمارهم اليوم. من سُجل في مرحلتين يظهر في كلتيهما.',
    period: 'now',
    bar: 'students',
    figures: [{ key: 'students', title: 'عدد الطلاب', type: 'count' }],
    columns: [
      LEVEL,
      { key: 'under6', title: 'أقل من 6 سنوات', type: 'count' },
      { key: 'from6', title: 'من 6 إلى 11', type: 'count' },
      { key: 'from12', title: 'من 12 إلى 14', type: 'count' },
      { key: 'from15', title: 'من 15 إلى 17', type: 'count' },
      { key: 'adults', title: '18 سنة فأكثر', type: 'count' },
      { key: 'unknown', title: 'العمر غير مسجل', type: 'count' },
      { key: 'students', title: 'الطلاب', type: 'count' },
    ],
  },
  {
    ...BASE,
    id: 'school-fees',
    title: 'الرسوم والتحصيل حسب الفصل',
    about:
      'المستحق على التسجيلات حتى الآن شاملًا الضريبة: المفوتر بعد الإشعارات الدائنة، وما لم يُفوتر، والمحصل، والمتبقي. ما سُدد زيادة على الفاتورة رصيد دائن.',
    period: 'now',
    bar: 'open',
    figures: [{ key: 'rate', title: 'نسبة التحصيل', type: 'percent' }],
    columns: [
      GROUP,
      LEVEL,
      { key: 'enrollments', title: 'التسجيلات', type: 'count' },
      { key: 'agreed', title: 'الرسوم المستحقة', type: 'money' },
      { key: 'invoiced', title: 'المفوتر', type: 'money' },
      { key: 'unbilled', title: 'غير المفوتر', type: 'money' },
      { key: 'collected', title: 'المحصل', type: 'money' },
      { key: 'open', title: 'المتبقي', type: 'money' },
      { key: 'overdue', title: 'المتأخر', type: 'money' },
      { key: 'credit', title: 'رصيد دائن', type: 'money' },
      { key: 'rate', title: 'نسبة التحصيل', type: 'percent' },
    ],
  },
  {
    ...BASE,
    id: 'school-overdue',
    title: 'الأقساط المتأخرة وأعمارها',
    about:
      'ما تجاوز تاريخ استحقاقه ولم يُسدد لكل طالب وولي أمره، موزعًا على أيام التأخير، شاملًا الضريبة.',
    period: 'now',
    bar: 'open',
    columns: [
      STUDENT,
      GUARDIAN,
      PHONE,
      GROUP,
      { key: 'installments', title: 'الأقساط المتأخرة', type: 'count' },
      { key: 'oldest', title: 'أقدم استحقاق', type: 'date' },
      { key: 'days', title: 'أيام التأخير', type: 'count' },
      { key: 'd30', title: 'حتى 30 يومًا', type: 'money' },
      { key: 'd60', title: '31 إلى 60', type: 'money' },
      { key: 'd90', title: '61 إلى 90', type: 'money' },
      { key: 'over90', title: 'أكثر من 90', type: 'money' },
      { key: 'open', title: 'إجمالي المتأخر', type: 'money' },
    ],
  },
  {
    ...BASE,
    id: 'school-collections',
    title: 'التحصيل اليومي للرسوم',
    about:
      'ما سُدد من فواتير الرسوم في كل صندوق أو بنك، ناقص السندات الملغاة في يوم إلغائها. لا يشمل المبالغ المردودة من الحسابات. الدفعة المقدمة الموزعة لاحقًا تظهر بتاريخ سند قبضها، فقد تتغير أيام سابقة.',
    period: 'range',
    columns: [
      DAY,
      { key: 'account', title: 'الصندوق أو البنك' },
      { key: 'receipts', title: 'السندات', type: 'count' },
      { key: 'taken', title: 'المحصّل', type: 'money' },
      { key: 'back', title: 'الملغى', type: 'money' },
      { key: 'net', title: 'صافي التحصيل', type: 'money' },
    ],
  },
  {
    ...BASE,
    id: 'school-discounts',
    title: 'الخصومات الممنوحة',
    about: 'خصومات التسجيلات المسجلة في الفترة من الرسوم شاملة الضريبة، ومنها من انسحب لاحقًا.',
    period: 'range',
    bar: 'discount',
    figures: [{ key: 'share', title: 'نسبة الخصم', type: 'percent' }],
    columns: [
      DAY,
      { key: 'number', title: 'رقم التسجيل' },
      STUDENT,
      GROUP,
      { key: 'total', title: 'الرسوم قبل الخصم', type: 'money' },
      { key: 'discount', title: 'الخصم', type: 'money' },
      { key: 'net', title: 'الرسوم بعد الخصم', type: 'money' },
      { key: 'share', title: 'نسبة الخصم', type: 'percent' },
    ],
  },
  {
    ...BASE,
    id: 'school-attendance',
    title: 'نسبة الحضور حسب الفصل',
    about: 'سجلات الحضور المدونة في الفترة. الحاضر والمتأخر حضور، والغياب بعذر لا يُحسب حضورًا.',
    period: 'range',
    bar: 'rate',
    figures: [{ key: 'rate', title: 'نسبة الحضور', type: 'percent' }],
    columns: [
      OF_GROUP,
      LEVEL,
      { key: 'days', title: 'أيام رصد الحضور', type: 'count' },
      { key: 'students', title: 'الطلاب', type: 'count' },
      ...MARKS,
    ],
  },
  {
    ...BASE,
    id: 'school-absences',
    title: 'الطلاب الأكثر غيابًا',
    about: 'من سُجل عليه غياب بلا عذر في الفترة، الأكثر غيابًا أولًا، مع ولي الأمر للمتابعة.',
    period: 'range',
    bar: 'absent',
    columns: [
      STUDENT,
      GROUP,
      GUARDIAN,
      PHONE,
      { key: 'marks', title: 'السجلات', type: 'count' },
      { key: 'absent', title: 'غائب', type: 'count' },
      { key: 'excused', title: 'غياب بعذر', type: 'count' },
      { key: 'late', title: 'حضور متأخر', type: 'count' },
      { key: 'rate', title: 'نسبة الحضور', type: 'percent' },
      { key: 'lastAbsence', title: 'آخر غياب', type: 'date' },
    ],
  },
  {
    ...BASE,
    id: 'school-results',
    title: 'نتائج التقييمات حسب الفصل',
    about:
      'متوسط وأعلى وأدنى درجة لكل تقييم في الفترة، من الدرجات المرصودة فقط. لا توجد درجة نجاح محددة، فتُعرض نسبة من حقق النصف.',
    period: 'range',
    figures: [AVERAGE, HALF],
    columns: [
      DAY,
      OF_GROUP,
      { key: 'subject', title: 'المادة' },
      { key: 'title', title: 'اسم التقييم' },
      { key: 'max', title: 'الدرجة العظمى', type: 'qty' },
      { key: 'students', title: 'المرصود لهم', type: 'count' },
      { key: 'average', title: 'متوسط الدرجة', type: 'qty' },
      AVERAGE,
      HALF,
      { key: 'highest', title: 'أعلى درجة', type: 'qty' },
      { key: 'lowest', title: 'أدنى درجة', type: 'qty' },
    ],
  },
  {
    ...BASE,
    id: 'school-student-results',
    title: 'نتائج الطلاب',
    about: 'مجموع درجات كل طالب ونسبته في تقييمات الفترة المرصودة له.',
    period: 'range',
    columns: [
      STUDENT,
      GROUP,
      { key: 'assessments', title: 'التقييمات', type: 'count' },
      { key: 'score', title: 'مجموع الدرجات', type: 'qty' },
      { key: 'max', title: 'من أصل', type: 'qty' },
      { key: 'share', title: 'النسبة المئوية', type: 'percent' },
    ],
  },
  {
    ...BASE,
    id: 'school-teacher-load',
    title: 'نصاب المعلمين من الحصص',
    about: 'الحصص الأسبوعية لكل معلم أو مدرب وساعاتها في الفصول والدورات النشطة.',
    period: 'now',
    bar: 'hours',
    columns: [
      { key: 'teacher', title: 'المعلم أو المدرب' },
      { key: 'classes', title: 'الفصول أو الدورات', type: 'count' },
      { key: 'subjects', title: 'المواد' },
      { key: 'lessons', title: 'الحصص أسبوعيًا', type: 'count' },
      { key: 'hours', title: 'الساعات أسبوعيًا', type: 'qty' },
    ],
  },
];
