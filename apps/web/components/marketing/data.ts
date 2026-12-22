export const MKT = '/v1/marketing';

export type Channel = 'email' | 'whatsapp';
export type CampaignStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled';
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
  sent: { text: 'أُرسلت', tone: 'is-ok' },
  cancelled: { text: 'أُوقفت', tone: 'is-bad' },
};

export const RECIPIENT_STATUS: Record<Recipient['status'], { text: string; tone: string }> = {
  pending: { text: 'بالانتظار', tone: 'is-info' },
  sent: { text: 'أُرسلت', tone: 'is-ok' },
  failed: { text: 'فشلت', tone: 'is-bad' },
  skipped: { text: 'أوقف الرسائل', tone: 'is-warn' },
};

export function audienceText(a: Audience): string {
  if (a.source === 'customers') return 'كل العملاء النشطين';
  const status = { open: ' المفتوحة', won: ' الرابحة', lost: ' الخاسرة' };
  return `فرص البيع${a.status ? status[a.status] : ''}${a.leadSource ? ` من «${a.leadSource}»` : ''}`;
}
