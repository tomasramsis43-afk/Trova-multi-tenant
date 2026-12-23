import { describe, expect, it } from 'vitest';
import {
  commandAllowed,
  exampleCommands,
  parseCommand,
  urlId,
  type Command,
} from '../lib/commands';
import { SCREENS, searchScreens, type Access } from '../lib/nav';

const invoice = (name: string) => ({ kind: 'new', doc: 'invoice', name });

describe('parseCommand', () => {
  it.each<[string, Partial<Command> | object]>([
    ['فاتورة لمكتب الوادي', invoice('مكتب الوادي')],
    ['فاتوره لمكتب الوادى', invoice('مكتب الوادى')],
    ['فَاتُورَة جديدة لشركة الريم', invoice('شركة الريم')],
    ['فاتورة مبيعات جديدة إلى مؤسسة النخيل', invoice('مؤسسة النخيل')],
    ['اعمل فاتورة لـ مكتب الوادي', invoice('مكتب الوادي')],
    ['أنشئ فاتورة لـمكتب الوادي', invoice('مكتب الوادي')],
    ['من فضلك سجّل فاتورة للريم', invoice('الريم')],
    ['عايز اعمل فاتورة للعميل أحمد', invoice('أحمد')],
    ['ابغى فاتـورة لشركة الريم', invoice('شركة الريم')],
    ['فاتورة جديدة', { kind: 'new', doc: 'invoice' }],
    ['سوّي فاتورة', { kind: 'new', doc: 'invoice' }],
    ['عرض سعر لمكتب الوادي', { kind: 'new', doc: 'quote', name: 'مكتب الوادي' }],
    ['عرض أسعار لشركة الريم', { kind: 'new', doc: 'quote', name: 'شركة الريم' }],
    ['أمر بيع لمكتب الوادي', { kind: 'new', doc: 'order', name: 'مكتب الوادي' }],
    ['امر بيع جديد', { kind: 'new', doc: 'order' }],
    ['سجّل 10,000 دفعة من مكتب الوادي', { kind: 'receipt', name: 'مكتب الوادي', amount: '10000' }],
    ['قبض ٥٠٠ من مكتب الوادي', { kind: 'receipt', name: 'مكتب الوادي', amount: '500' }],
    ['قبض ١٬٥٠٠٫٥ من الريم', { kind: 'receipt', name: 'الريم', amount: '1500.5' }],
    ['تحصيل من شركة الريم', { kind: 'receipt', name: 'شركة الريم' }],
    ['دفعة من مكتب الوادي بمبلغ 750', { kind: 'receipt', name: 'مكتب الوادي', amount: '750' }],
    ['استلمنا من مكتب الوادي 300 ريال', { kind: 'receipt', name: 'مكتب الوادي', amount: '300' }],
    ['استلمت 500 جنيه من أحمد', { kind: 'receipt', name: 'أحمد', amount: '500' }],
    ['سجل 200 من ليلى', { kind: 'receipt', name: 'ليلى', amount: '200' }],
    ['قبض 10 آلاف من الريم', { kind: 'receipt', name: 'الريم' }],
    ['تحصيل من شركة 2000', { kind: 'receipt', name: 'شركة 2000' }],
    ['سند قبض جديد', { kind: 'receipt' }],
    ['سند قبض لمكتب الوادي', { kind: 'receipt', name: 'مكتب الوادي' }],
    ['قبض 500', { kind: 'receipt', amount: '500' }],
    ['فواتير مكتب الوادي', { kind: 'invoices', name: 'مكتب الوادي' }],
    ['افتح فواتير العميل أحمد', { kind: 'invoices', name: 'أحمد' }],
    ['فواتير المبيعات لمكتب الوادي', { kind: 'invoices', name: 'مكتب الوادي' }],
    ['الفواتير المتأخرة', { kind: 'overdue' }],
    ['فواتير متاخره', { kind: 'overdue' }],
    ['كشف حساب مكتب الوادي', { kind: 'statement', name: 'مكتب الوادي' }],
    ['كشف حساب المورد مصنع الخشب', { kind: 'statement', name: 'مصنع الخشب', party: 'supplier' }],
    ['كشف حساب للعميل أحمد', { kind: 'statement', name: 'أحمد', party: 'customer' }],
    ['INV-000148', { kind: 'number', number: 'INV-000148' }],
    ['inv 148', { kind: 'number', number: 'INV-148' }],
    ['148', { kind: 'number', number: '148' }],
    ['فاتورة رقم ١٤٨', { kind: 'number', number: '148' }],
  ])('%s', (text, command) => {
    expect(parseCommand(text)).toMatchObject(command);
  });

  it.each([
    ['كم بعنا اليوم', 'salesToday'],
    ['بعنا كام النهارده؟', 'salesToday'],
    ['مبيعات اليوم', 'salesToday'],
    ['كم بعنا هذا الشهر', 'salesMonth'],
    ['بعنا بكام الشهر ده', 'salesMonth'],
    ['كم معي', 'cash'],
    ['معايا كام', 'cash'],
    ['رصيد الصندوق', 'cash'],
    ['كم لي عند العملاء', 'receivable'],
    ['لينا كام عند العملاء', 'receivable'],
    ['كم علي للموردين', 'payable'],
    ['علينا كام للموردين', 'payable'],
    ['أرباح الشهر', 'profitMonth'],
    ['كسبنا كام الشهر ده', 'profitMonth'],
  ])('%s asks for a figure', (text, figure) => {
    expect(parseCommand(text)).toEqual({ kind: 'figure', figure });
  });

  it('keeps the first letter as another spelling to try', () => {
    expect(parseCommand('فواتير لينا')).toMatchObject({ name: 'ينا', alt: 'لينا' });
  });

  it.each([
    '',
    'فاتورة',
    'فاتورة مكتب',
    'فاتورة شراء جديدة',
    'فاتورة لمورد',
    'فواتير',
    'فواتير المبيعات',
    'فواتير الشراء',
    'فواتير المورد أحمد',
    'عروض الأسعار',
    'عرض سعر',
    'عرض سعر من مورد',
    'أمر بيع',
    'أوامر الشراء',
    'كشف حساب',
    'سند قبض',
    'سندات القبض',
    'تحصيل',
    'دفعة لمورد الأخشاب',
    'دفعة من المورد أحمد',
    'قيد جديد',
    'المبيعات',
    'الصندوق',
    'العملاء',
    'كم',
    'مكتب الوادي',
  ])('«%s» is not a command', (text) => {
    expect(parseCommand(text)).toBeNull();
  });

  it('never takes a screen name for a command, and still finds it', () => {
    for (const s of SCREENS) expect(parseCommand(s.title), s.title).toBeNull();
    for (const text of ['فواتير المبيعات', 'عروض الأسعار', 'كشف حساب']) {
      expect(searchScreens(text, [...SCREENS]).length, text).toBeGreaterThan(0);
    }
  });
});

describe('who may', () => {
  const access = (permissions: string[], modules: string[]) =>
    ({ isOwner: false, permissions, modules }) as unknown as Access;

  it('needs both the permission and the app', () => {
    const command = parseCommand('فاتورة جديدة')!;
    expect(commandAllowed(command, access(['sales.invoices.create'], ['sales']))).toBe(true);
    expect(commandAllowed(command, access(['sales.invoices.view'], ['sales']))).toBe(false);
    expect(commandAllowed(command, access(['sales.invoices.create'], []))).toBe(false);
    expect(commandAllowed(command, null)).toBe(false);
  });

  it('offers only examples the user may run', () => {
    expect(exampleCommands(access([], ['sales', 'accounting']))).toEqual([]);
    expect(exampleCommands(access(['sales.invoices.view'], ['sales']))).toEqual([
      'الفواتير المتأخرة',
    ]);
  });

  it('takes only an id from the address', () => {
    expect(urlId('11111111-1111-4111-8111-111111111111')).toBeTruthy();
    expect(urlId('c1')).toBe('');
    expect(urlId('../x')).toBe('');
    expect(urlId(null)).toBe('');
  });
});
