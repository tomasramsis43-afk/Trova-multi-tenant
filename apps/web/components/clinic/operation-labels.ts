import { ApiError } from '../../lib/api';
import { isEn, tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText } from '../purchases/common';
import { formatDate } from '../../lib/format';
import { clock, type Anesthesia, type OperationStatus, type Side, type Stage } from './data';
import type { TeamRole } from './data';

export const OPERATION_STATUS: Record<OperationStatus, { text: string; tone: string }> = {
  scheduled: { text: 'مجدولة', tone: '' },
  in_progress: { text: 'جارية', tone: 'is-warn' },
  done: { text: 'تمت', tone: 'is-ok' },
  cancelled: { text: 'ملغاة', tone: 'is-bad' },
};

export const ANESTHESIA: Record<Anesthesia, string> = {
  general: 'تخدير كلي',
  spinal: 'تخدير نصفي (شوكي)',
  epidural: 'تخدير فوق الجافية',
  regional: 'تخدير ناحي',
  local: 'تخدير موضعي',
  sedation: 'تهدئة',
  none: 'بدون تخدير',
};

export const SIDE: Record<Side, string> = {
  right: 'الجانب الأيمن',
  left: 'الجانب الأيسر',
  both: 'الجانبان',
  na: 'لا ينطبق',
};

export const TEAM_ROLE: Record<TeamRole, string> = {
  assistant: 'جراح مساعد',
  anesthetist: 'طبيب التخدير',
  scrub_nurse: 'ممرض التعقيم',
  circulating_nurse: 'ممرض العمليات المتجول',
  technician: 'فني',
  other: 'أخرى',
};

/** The three pauses of the checklist, each named by when it is done. */
export const STAGE: Record<Stage, string> = {
  sign_in: 'قبل التخدير',
  time_out: 'الوقفة التأكيدية قبل الشق الجراحي',
  sign_out: 'قبل مغادرة غرفة العمليات',
};

/** The items of the WHO surgical safety checklist, by the server's keys. */
export const CHECK_ITEM: Record<string, string> = {
  identity: 'تأكيد هوية المريض',
  site_marked: 'تحديد موضع العملية بعلامة',
  consent: 'وجود الموافقة على العملية',
  anesthesia_check: 'فحص جهاز التخدير وأدويته',
  oximeter: 'تشغيل جهاز قياس تشبع الأكسجين على المريض',
  allergies: 'مراجعة الحساسية المعروفة',
  airway: 'تقييم خطر صعوبة مجرى الهواء أو الاستنشاق',
  blood_loss: 'تقييم خطر نزف يتجاوز 500 مل وتوافر الدم',
  team_intro: 'تعريف أعضاء الفريق بأسمائهم وأدوارهم',
  confirm_patient: 'تأكيد المريض والإجراء وموضع العملية',
  antibiotic: 'إعطاء المضاد الحيوي الوقائي خلال 60 دقيقة',
  imaging: 'عرض صور الأشعة اللازمة',
  critical_events: 'مراجعة الأحداث الحرجة المتوقعة',
  sterility: 'تأكيد تعقيم الأدوات',
  procedure_recorded: 'تسجيل اسم الإجراء الذي أُجري',
  counts: 'اكتمال عد الأدوات والإسفنج والإبر',
  specimens_labelled: 'وضع بيانات المريض على العينات',
  equipment: 'معالجة مشكلات الأجهزة',
  recovery_plan: 'مراجعة خطة الإفاقة والرعاية',
};

export const CONSENT_NEED: Record<'procedure' | 'anesthesia', string> = {
  procedure: 'إقرار العملية',
  anesthesia: 'إقرار التخدير',
};

/** The missing consents, named in one line. */
export const consentList = (kinds: ('procedure' | 'anesthesia')[]) =>
  kinds.map((k) => tr(CONSENT_NEED[k])).join(isEn() ? ', ' : '، '); // i18n-ignore: punctuation

/** Kept left to right inside an Arabic sentence. */
const isolate = (text: string) => `\u2068${text}\u2069`;

/** «من 09:00 إلى 11:00», or the start alone when no length is written. In words, so that
 * neither direction of the line can swap the two ends. */
export function timeRange(start: number | null, duration: number | null): string {
  if (start === null) return '';
  return duration === null
    ? isolate(clock(start))
    : tr('من {from} إلى {to}', {
        from: isolate(clock(start)),
        to: isolate(clock((start + duration) % 1440)),
      });
}

/** A clash says who is taken, when and where; other errors as usual. */
export function operationError(err: unknown): string {
  if (!(err instanceof ApiError)) return errorText(err, CLINIC_ERRORS);
  if (err.code === 'CONSENT_REQUIRED') {
    const missing = (err.details as { missing?: ('procedure' | 'anesthesia')[] }).missing ?? [];
    return tr('يلزم قبل بدء العملية إقرار موقّع وسارٍ: {list}.', { list: consentList(missing) });
  }
  const d = err.details as {
    who?: string;
    from?: number;
    to?: number;
    date?: string;
    room?: string | null;
    turnoverMinutes?: number;
    count?: number;
  };
  if (err.code === 'SURGEON_HAS_APPOINTMENTS') {
    return tr('للجراح مواعيد محجوزة في هذا الوقت (عددها {count}).', { count: d.count ?? 0 });
  }
  if (d.from === undefined || d.to === undefined) return errorText(err, CLINIC_ERRORS);
  const vars = {
    who: isolate(d.who ?? ''),
    from: isolate(clock(d.from)),
    to: isolate(clock(d.to)),
    date: isolate(formatDate(d.date)),
    room: isolate(d.room ?? ''),
  };
  if (err.code === 'ROOM_BUSY') {
    // The cleaning explains a refusal of a time that looks free.
    return d.turnoverMinutes
      ? tr('الغرفة محجوزة من {from} إلى {to} يوم {date}، ويلزم للتنظيف {n} دقيقة قبلها وبعدها.', {
          ...vars,
          n: d.turnoverMinutes,
        })
      : tr('الغرفة محجوزة من {from} إلى {to} يوم {date}.', vars);
  }
  if (err.code === 'SURGEON_BUSY') {
    return d.room
      ? tr('الجراح {who} مشغول من {from} إلى {to} يوم {date} في {room}.', vars)
      : tr('الجراح {who} مشغول من {from} إلى {to} يوم {date}.', vars);
  }
  if (err.code === 'TEAM_BUSY') {
    return d.room
      ? tr('{who} مشغول من {from} إلى {to} يوم {date} في {room}.', vars)
      : tr('{who} مشغول من {from} إلى {to} يوم {date}.', vars);
  }
  return errorText(err, CLINIC_ERRORS);
}
