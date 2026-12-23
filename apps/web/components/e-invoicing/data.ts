import type { Problem } from '../../lib/messages/e-invoicing';

export type EInvoiceStatus =
  | 'pending'
  | 'blocked'
  | 'failed'
  // ZATCA
  | 'signed'
  | 'cleared'
  | 'reported'
  | 'rejected'
  // ETA
  | 'built'
  | 'submitted'
  | 'valid'
  | 'invalid';
export type Environment = 'sandbox' | 'simulation' | 'production';

/** What an invoice or credit note says about its e-invoice. */
export interface EInvoice {
  authority?: undefined;
  id: string;
  status: EInvoiceStatus;
  simplified: boolean | null;
  qr: string | null;
  problems: Problem[];
  environment: Environment | null;
  answeredAt: string | null;
}

/** The same for an Egyptian company. */
export interface EtaInvoice {
  authority: 'eta';
  id: string;
  status: EInvoiceStatus;
  problems: Problem[];
  uuid: string | null;
  answeredAt: string | null;
}

/** The tax authority a company answers to, as the shared screens need it. */
export interface TaxSystem {
  base: string;
  name: string;
  short: string;
  statuses: EInvoiceStatus[];
  /** The kind of file a document is. */
  file: 'XML' | 'JSON';
}
export const ZATCA: TaxSystem = {
  base: '/v1/e-invoicing',
  name: 'هيئة الزكاة والضريبة والجمارك',
  short: 'الهيئة',
  statuses: ['pending', 'blocked', 'signed', 'failed', 'cleared', 'reported', 'rejected'],
  file: 'XML',
};
export const ETA: TaxSystem = {
  base: '/v1/e-invoicing/eta',
  name: 'مصلحة الضرائب المصرية',
  short: 'المصلحة',
  statuses: ['pending', 'blocked', 'built', 'failed', 'submitted', 'valid', 'invalid'],
  file: 'JSON',
};

export const E_STATUS: Record<EInvoiceStatus, { text: string; tone: string }> = {
  pending: { text: 'قيد التجهيز', tone: 'is-info' },
  blocked: { text: 'بيانات ناقصة', tone: 'is-warn' },
  signed: { text: 'بانتظار الإرسال', tone: 'is-info' },
  failed: { text: 'لم تُرسل', tone: 'is-bad' },
  cleared: { text: 'معتمدة من الهيئة', tone: 'is-ok' },
  reported: { text: 'أُبلغت الهيئة', tone: 'is-ok' },
  rejected: { text: 'مرفوضة من الهيئة', tone: 'is-bad' },
  built: { text: 'بانتظار الإرسال', tone: 'is-info' },
  submitted: { text: 'تفحصها المصلحة', tone: 'is-info' },
  valid: { text: 'مقبولة من المصلحة', tone: 'is-ok' },
  invalid: { text: 'مرفوضة من المصلحة', tone: 'is-bad' },
};

export const ENVIRONMENT: Record<Environment, string> = {
  sandbox: 'بيئة المطورين (تجربة)',
  simulation: 'بيئة المحاكاة (تجربة)',
  production: 'البيئة الفعلية',
};

/** One that ETA took but never judged is asked about again, not sent again. */
export const canRetry = (s: EInvoiceStatus, problems: Problem[]) =>
  ['blocked', 'failed', 'rejected', 'invalid'].includes(s) ||
  (s === 'submitted' && problems.length > 0);

/**
 * What the printed document may say. The QR code and the "tax invoice" title appear only on a
 * real e-invoice: a standard one after ZATCA accepts it, a simplified one once it is signed.
 */
export function printed(
  e: EInvoice | EtaInvoice | null | undefined,
  kind: 'invoice' | 'credit-note' | 'debit-note',
  plainTitle: string,
): { title: string; qr: string | null; warning: string | null } {
  const plain = { title: plainTitle, qr: null, warning: null };
  // ETA is connected for testing only, so nothing sent there makes the paper a tax invoice.
  if (!e || e.authority) return plain;
  if (e.environment && e.environment !== 'production') return plain;
  const accepted = e.status === 'cleared' || e.status === 'reported';
  const ready = accepted || (e.simplified && (e.status === 'signed' || e.status === 'failed'));
  if (!ready) {
    return {
      ...plain,
      warning: 'الفاتورة الإلكترونية لم تكتمل بعد. لا تُسلَّم هذه النسخة للعميل.', // i18n-ignore
    };
  }
  const name = {
    invoice: 'فاتورة ضريبية', // i18n-ignore
    'credit-note': 'إشعار دائن لفاتورة ضريبية', // i18n-ignore
    'debit-note': 'إشعار مدين لفاتورة ضريبية', // i18n-ignore
  }[kind];
  return {
    title: e.simplified ? `${name} مبسطة` /* i18n-ignore: printed */ : name,
    qr: e.qr,
    warning: null,
  };
}

/** For a private buyer in Egypt. */
export const ID_SCHEME_EG: Record<string, string> = { NID: 'رقم قومي', PAS: 'جواز سفر' };

/** The kinds of identification ZATCA accepts for a buyer with no VAT number. */
export const ID_SCHEME: Record<string, string> = {
  CRN: 'سجل تجاري',
  '700': 'رقم 700',
  MOM: 'رخصة البلديات والإسكان',
  MLS: 'رخصة الموارد البشرية',
  SAG: 'رخصة وزارة الاستثمار',
  TIN: 'رقم مميز',
  OTH: 'رقم آخر لمنشأة',
  NAT: 'هوية وطنية',
  IQA: 'إقامة',
  GCC: 'هوية خليجية',
  PAS: 'جواز سفر',
};

/** Why a line carries no tax, by tax category (codes of ZATCA). */
export const EXEMPTION: Record<'Z' | 'E', Record<string, string>> = {
  Z: {
    'VATEX-SA-32': 'تصدير سلع',
    'VATEX-SA-33': 'تصدير خدمات',
    'VATEX-SA-34-1': 'نقل دولي للسلع',
    'VATEX-SA-34-2': 'نقل دولي للركاب',
    'VATEX-SA-34-3': 'خدمات مرتبطة بنقل الركاب الدولي',
    'VATEX-SA-34-4': 'توريد وسيلة نقل مؤهلة',
    'VATEX-SA-34-5': 'خدمات مرتبطة بنقل السلع أو الركاب',
    'VATEX-SA-35': 'أدوية ومعدات طبية',
    'VATEX-SA-36': 'معادن مؤهلة',
    'VATEX-SA-EDU': 'تعليم خاص للمواطنين',
    'VATEX-SA-HEA': 'رعاية صحية خاصة للمواطنين',
    'VATEX-SA-MLTRY': 'سلع عسكرية مؤهلة',
  },
  E: {
    'VATEX-SA-29': 'خدمات مالية',
    'VATEX-SA-29-7': 'تأمين على الحياة',
    'VATEX-SA-30': 'معاملات عقارية',
  },
};
