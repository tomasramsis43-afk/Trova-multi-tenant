import { SCREENS, canSee, type Access, type GroupId } from '../nav';
import { suits } from '../sector-screens';
import { CLINIC_REPORTS } from './clinic';
import { POS_REPORTS } from './pos';
import { RESTAURANT_REPORTS } from './restaurant';
import { PHARMACY_REPORTS } from './pharmacy';
import { DISTRIBUTION_REPORTS } from './distribution';
import { INVENTORY_REPORTS } from './inventory';
import type { ReportInfo } from './types';

export * from './types';

/** Every operational report, each line of business in its own file. */
export const REPORTS: readonly ReportInfo[] = [
  ...CLINIC_REPORTS,
  ...POS_REPORTS,
  ...RESTAURANT_REPORTS,
  ...PHARMACY_REPORTS,
  ...DISTRIBUTION_REPORTS,
  ...INVENTORY_REPORTS,
];

/** Whether the report belongs to this company's line of business. The server checks the rest. */
export const suitsReport = (report: ReportInfo, access: Access): boolean =>
  !report.screen || suits(report.screen, access);

export interface ReportLink {
  title: string;
  about: string;
  href: string;
  /** The screen in lib/nav that decides who may see it. */
  screen: string;
  group: GroupId;
}

/** Reports with a screen of their own, listed beside the others. */
const SCREEN_REPORTS: readonly ReportLink[] = [
  {
    title: 'المبيعات والأرباح',
    about: 'المبيعات والتكلفة والربح حسب الصنف أو العميل أو التصنيف أو الفرع.',
    href: '/accounting/reports?tab=sales',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'المشتريات',
    about: 'المشتريات حسب الصنف أو المورد بعد المرتجعات.',
    href: '/accounting/reports?tab=purchases',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'أعمار الديون',
    about: 'ما على العملاء وما للموردين موزعًا على مدة التأخير.',
    href: '/accounting/reports?tab=aging',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'كشف حساب عميل أو مورد',
    about: 'حركة حساب طرف واحد ورصيده في الفترة.',
    href: '/accounting/reports?tab=statement',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'قائمة الدخل',
    about: 'الإيرادات والمصروفات وصافي الربح في الفترة.',
    href: '/accounting/reports?tab=income',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'قائمة المركز المالي',
    about: 'الأصول والالتزامات وحقوق الملكية في تاريخ محدد.',
    href: '/accounting/reports?tab=balance',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'التدفقات النقدية',
    about: 'مصادر النقد واستخداماته في الفترة.',
    href: '/accounting/reports?tab=cash',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'إقرار ضريبة القيمة المضافة',
    about: 'ضريبة المبيعات والمشتريات وصافي المستحق.',
    href: '/accounting/reports?tab=vat',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'ميزان المراجعة',
    about: 'أرصدة الحسابات وحركتها في الفترة.',
    href: '/accounting/reports?tab=trial',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'مراكز التكلفة',
    about: 'إيراد كل مركز تكلفة ومصروفاته وصافيه.',
    href: '/accounting/reports?tab=centers',
    screen: 'reports',
    group: 'accounting',
  },
  {
    title: 'أرصدة المخزون والتقارير',
    about: 'الأرصدة والتقييم وحركة الأصناف في المستودعات.',
    href: '/inventory/stock',
    screen: 'stock',
    group: 'inventory',
  },
  {
    title: 'نسبة الفوز بالفرص',
    about: 'الفرص الرابحة والخاسرة وأسباب الخسارة.',
    href: '/crm/report',
    screen: 'crm-report',
    group: 'sales',
  },
  {
    title: 'الإشغال وسجل النزلاء',
    about: 'نسبة الإشغال ومتوسط سعر الليلة وسجل النزلاء.',
    href: '/hotel/report',
    screen: 'hotel-report',
    group: 'hotel',
  },
  {
    title: 'ربحية السيارات',
    about: 'إيراد كل سيارة ومصروفاتها وصافيها.',
    href: '/fleet/report',
    screen: 'fleet-report',
    group: 'fleet',
  },
];

export const screenReports = (access: Access): ReportLink[] =>
  SCREEN_REPORTS.filter((r) =>
    canSee(
      SCREENS.find((s) => s.id === r.screen)!,
      access,
    ),
  );
