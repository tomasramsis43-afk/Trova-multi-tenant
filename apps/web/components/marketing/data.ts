import { tr } from '../../lib/i18n';
export const MKT = '/v1/marketing';

export type Channel = 'email' | 'whatsapp';
export type CampaignStatus = 'draft' | 'scheduled' | 'sending' | 'paused' | 'sent' | 'cancelled';
export type Audience =
  | { source: 'customers' }
  | { source: 'leads'; status?: 'open' | 'won' | 'lost'; leadSource?: string };

export interface Campaign {
  id: string;
  name: string;
  channel: Channel;
  status: CampaignStatus;
  subject: string | null;
  body: string;
  replyTo: string | null;
  audience: Audience;
  scheduledAt: string | null;
  pausedReason: string | null;
  createdAt: string;
  counts: { pending: number; sent: number; failed: number; skipped: number };
}

export interface CampaignList {
  email: { limit: number; left: number };
  campaigns: Campaign[];
}

export interface Recipient {
  id: string;
  name: string;
  address: string;
  status: 'pending' | 'sent' | 'failed' | 'skipped';
  error: string | null;
}

export const CHANNEL_NAME: Record<Channel, string> = { email: 'بريد', whatsapp: 'واتساب' };

export const STATUS: Record<CampaignStatus, { text: string; tone: string }> = {
  draft: { text: 'مسودة', tone: '' },
  scheduled: { text: 'مجدولة', tone: 'is-info' },
  sending: { text: 'قيد الإرسال', tone: 'is-warn' },
  paused: { text: 'متوقفة مؤقتًا', tone: 'is-bad' },
  sent: { text: 'أُرسلت', tone: 'is-ok' },
  cancelled: { text: 'أُوقفت', tone: 'is-bad' },
};

export const RECIPIENT_STATUS: Record<Recipient['status'], { text: string; tone: string }> = {
  pending: { text: 'بالانتظار', tone: 'is-info' },
  sent: { text: 'أُرسلت', tone: 'is-ok' },
  failed: { text: 'فشلت', tone: 'is-bad' },
  skipped: { text: 'أوقف الرسائل', tone: 'is-warn' },
};

/** Why a campaign stopped, or a scheduled one did not go. */
export const PAUSE_REASON: Record<string, string> = {
  MAIL_REJECTED: 'رفض مزود البريد الإرسال. بدون دومين موثّق لا يصل البريد إلا لصاحب حساب الإرسال.',
  MAIL_UNAVAILABLE: 'تعذر الوصول إلى مزود البريد مرات متتالية.',
  SUBSCRIPTION: 'الاشتراك غير نشط أو قسم التسويق غير مفعّل.',
  PERMISSION_DENIED: 'من جدول الحملة لا يملك صلاحية عرض كل الفرص.',
  MODULE_DISABLED: 'القسم الذي يأتي منه الجمهور غير مفعّل.',
  NO_RECIPIENTS: 'لم يوجد من تصله الرسالة في موعدها.',
  TOO_MANY_RECIPIENTS: 'عدد المستلمين أكبر من 2000.',
  ERROR: 'حدث خطأ أثناء الإرسال.',
};

export function audienceText(a: Audience): string {
  if (a.source === 'customers') return tr('كل العملاء النشطين');
  const status = { open: tr(' المفتوحة'), won: tr(' الرابحة'), lost: tr(' الخاسرة') };
  return tr('فرص البيع{value}{value2}', {
    value: a.status ? status[a.status] : '',
    value2: a.leadSource ? tr(' من «{leadSource}»', { leadSource: a.leadSource }) : '',
  });
}
