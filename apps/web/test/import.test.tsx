import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }),
  usePathname: () => '/imports',
  useSearchParams: () => nav.params,
}));

import ImportsPage from '../app/(app)/imports/page';
import {
  autoMap,
  findHeader,
  IMPORT_TYPES,
  mapRows,
  templateRows,
  type ImportKind,
  withPriceMeaning,
} from '../lib/import/fields';
import { decode, numberText, openTable, parseCsv, writeXlsx } from '../lib/import/table';
import { SessionProvider } from '../lib/session';

const typeOf = (kind: ImportKind) => IMPORT_TYPES.find((t) => t.kind === kind)!;
const cellsOf = (text: string) => parseCsv(text).map((r) => r.cells);

describe('csv', () => {
  it('reads quotes, line breaks inside cells, and any common separator', () => {
    expect(cellsOf('\uFEFFa,b\r\n"x, ""y""","1\n2"\r\n\r\n,\r\nz,')).toEqual([
      ['a', 'b'],
      ['x, "y"', '1\n2'],
      ['z', ''],
    ]);
    expect(cellsOf('a;b\n1,5;2')).toEqual([
      ['a', 'b'],
      ['1,5', '2'],
    ]);
    expect(cellsOf('sep=;\na;b')).toEqual([['a', 'b']]);
  });

  it('keeps the row numbers the user sees when rows are empty', () => {
    expect(parseCsv('a\n\n\nb').map((r) => r.n)).toEqual([1, 4]);
  });

  it('falls back to Windows Arabic when the bytes are not UTF-8', () => {
    expect(decode(new Uint8Array([0xc7, 0xe1, 0xc7, 0xd3, 0xe3]))).toBe('الاسم');
    expect(decode(strToU8('الاسم'))).toBe('الاسم');
  });
});

describe('xlsx', () => {
  it('reads back the template it writes', () => {
    const type = typeOf('items');
    const file = openTable(writeXlsx(type.title, templateRows(type)));
    expect(file.sheets).toEqual(['الأصناف']);
    const rows = file.read('الأصناف');
    expect(rows.map((r) => r.cells)).toEqual(templateRows(type));
    expect(Object.keys(autoMap(type, rows[0]!.cells))).toHaveLength(type.fields.length);
  });

  it('writes amounts as numbers and keeps codes as text', () => {
    const bytes = writeXlsx('س', [
      ['الرقم', 'الصافي'],
      ['007', { amount: '-1234.50' }],
    ]);
    const xml = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml']!);
    expect(xml).toContain('<c r="B2" s="3"><v>-1234.50</v></c>');
    expect(openTable(bytes).read('س')[1]!.cells).toEqual(['007', '-1234.5']);
  });

  it('reads shared strings, dates, long numbers, gaps and skips hidden sheets', () => {
    const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const bytes = zipSync({
      'xl/workbook.xml': strToU8(
        `<workbook ${ns} xmlns:r="${rel}"><sheets><sheet name="h" state="hidden" r:id="r1"/><sheet name="d" r:id="r2"/></sheets></workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
      ),
      'xl/sharedStrings.xml': strToU8(
        `<sst ${ns}><si><t>واحد</t></si><si><r><t>اث</t></r><r><t>نان</t></r><rPh><t>x</t></rPh></si></sst>`,
      ),
      'xl/styles.xml': strToU8(
        `<styleSheet ${ns}><numFmts><numFmt numFmtId="170" formatCode="dd/mm/yyyy"/><numFmt numFmtId="171" formatCode="0.00&quot;day&quot;"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/></cellXfs></styleSheet>`,
      ),
      'xl/worksheets/sheet1.xml': strToU8(`<worksheet ${ns}><sheetData/></worksheet>`),
      'xl/worksheets/sheet2.xml': strToU8(
        `<worksheet ${ns}><sheetData><row r="3"><c r="A3" t="s"><v>0</v></c><c r="C3" t="s"><v>1</v></c><c r="D3" s="1"><v>46388</v></c><c r="E3" s="2"><v>46388.5</v></c><c r="F3" s="3"><v>7</v></c><c r="G3"><v>9.665E+11</v></c><c r="H3" t="e"><v>#N/A</v></c></row></sheetData></worksheet>`,
      ),
    });
    const file = openTable(bytes);
    expect(file.sheets).toEqual(['d']);
    expect(file.read('d')).toEqual([
      { n: 3, cells: ['واحد', '', 'اثنان', '2027-01-01', '2027-01-01', '7', '966500000000', ''] },
    ]);
  });

  it.each([
    ['0.10000000000000001', '0.1'],
    ['1E-3', '0.001'],
    ['-12.5', '-12.5'],
    ['100', '100'],
    ['0', '0'],
    ['300000000000003', '300000000000003'],
    ['1234567.89', '1234567.89'],
  ])('writes the number %s as %s', (raw, out) => expect(numberText(raw)).toBe(out));

  it('names what is wrong with a file it cannot read', () => {
    const problem = (b: Uint8Array) => {
      try {
        openTable(b);
        return null;
      } catch (err) {
        return (err as { problem: string }).problem;
      }
    };
    expect(problem(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toBe('OLD_XLS');
    expect(problem(strToU8('<html><table>'))).toBe('NOT_A_TABLE');
    expect(problem(new Uint8Array([0x50, 0x4b, 1, 2, 3]))).toBe('FILE_BROKEN');
    expect(problem(zipSync({ 'a.xml': strToU8('<a/>') }))).toBe('NOT_A_TABLE');
  });
});

describe('column mapping', () => {
  it('finds the headings under a report title, whatever their spelling', () => {
    const type = typeOf('customers');
    const rows = parseCsv(
      'تقرير العملاء,,,\nرقم العميل,أسم العميل *,رقم الجوّال (اختياري),شيء آخر\nC1,النور,0500,x\n,,,تذييل',
    );
    const header = findHeader(type, rows);
    expect(header).toBe(1);
    const mapping = autoMap(type, rows[header]!.cells);
    expect(mapping).toEqual({ code: 0, nameAr: 1, phone: 2 });
    expect(mapRows(rows, header, mapping)).toEqual([
      { row: 3, values: { code: 'C1', nameAr: 'النور', phone: '0500' } },
    ]);
  });

  it('reads a plain price as tax inside for a shop, and as before tax elsewhere', () => {
    const items = typeOf('items');
    const shop = withPriceMeaning(items, true);
    for (const plain of ['السعر', 'سعر البيع', 'Price', 'السعر (ريال)']) {
      expect(autoMap(items, ['SKU', plain])).toEqual({ sku: 0, salePrice: 1 });
      expect(autoMap(shop, ['SKU', plain])).toEqual({ sku: 0, salePriceGross: 1 });
    }
    for (const t of [items, shop]) {
      expect(autoMap(t, ['السعر (شامل الضريبة)'])).toEqual({ salePriceGross: 0 });
      expect(autoMap(t, ['Price (incl. VAT)'])).toEqual({ salePriceGross: 0 });
      expect(autoMap(t, ['سعر البيع (قبل الضريبة)'])).toEqual({ salePrice: 0 });
      // The heading of an older template still says which price it is.
      expect(autoMap(t, ['سعر البيع قبل الضريبة'])).toEqual({ salePrice: 0 });
      // The sample row of the template fills one price only.
      const [head, sample] = templateRows(t);
      const filled = ['سعر البيع قبل الضريبة', 'سعر البيع شامل الضريبة'].filter(
        (h) => sample![head!.indexOf(h)] !== '',
      );
      expect(filled).toHaveLength(1);
    }
  });

  it('gives a column to one field only', () => {
    const map = autoMap(typeOf('items'), ['SKU', 'Name', 'Type', 'Serial Number', 'Barcode']);
    expect(map).toEqual({ sku: 0, nameAr: 1, isStocked: 2, barcode: 4 });
  });
});

describe('screen', () => {
  let calls: { path: string; body: Record<string, unknown> }[];
  let answers: { status: number; body: unknown }[];
  const access = (over: object = {}) => ({
    companyId: 'c1',
    company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
    isOwner: false,
    mfaSetupRequired: false,
    permissions: ['sales.customers.manage', 'accounting.journal.create'],
    modules: ['sales', 'accounting', 'inventory'],
    subscription: { status: 'trialing', writable: true, trialEndsAt: null },
    ...over,
  });
  let current: object;

  beforeEach(() => {
    calls = [];
    answers = [];
    current = access();
    nav.params = new URLSearchParams();
    localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init: RequestInit) => {
        const json = (status: number, body: unknown) =>
          new Response(JSON.stringify(body), { status });
        if (path === '/v1/me') {
          return json(200, {
            user: { id: 'u1', email: 'a@b.c', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
            companies: [{ id: 'c1', legalName: 'Co', tradeName: null, countryCode: 'SA' }],
            activeCompanyId: 'c1',
          });
        }
        if (path === '/v1/me/access') return json(200, { access: current });
        if (path === '/v1/accounting/accounts') {
          const a = { type: 'equity', isActive: true, isPostable: true, controlKind: null };
          return json(200, [
            { ...a, id: 'eq', code: '3101', nameAr: 'رأس المال', currency: null },
            { ...a, id: 'cash', code: '1101', nameAr: 'الصندوق', type: 'asset' },
          ]);
        }
        calls.push({ path, body: JSON.parse(String(init.body)) });
        const next = answers.shift()!;
        return json(next.status, next.body);
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const mount = () =>
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <ImportsPage />
      </SessionProvider>,
    );
  const upload = async (text: string) => {
    const file = new File([text], 'data.csv');
    file.arrayBuffer = async () => strToU8(text).slice().buffer;
    fireEvent.change(await screen.findByLabelText('الملف'), { target: { files: [file] } });
    await screen.findByText('2. ربط الأعمدة');
  };
  const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
  const result = (over: object = {}) => ({
    total: 1,
    ready: 1,
    skipped: 0,
    errorCount: 0,
    errors: [],
    documents: [],
    ...over,
  });

  it('checks, shows the errors by row, and writes only after a clean check', async () => {
    mount();
    await upload('الكود,اسم العميل\nC1,النور');
    answers.push({
      status: 200,
      body: result({
        ready: 0,
        errorCount: 1,
        errors: [{ row: 2, field: 'code', code: 'VALUE_INVALID' }],
      }),
    });
    fireEvent.click(button('فحص الملف'));
    await screen.findByText('قيمة غير مقبولة');
    expect(screen.getByRole('cell', { name: 'C1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^استيراد/ })).toBeNull();

    // A corrected file starts over.
    await upload('الكود,اسم العميل\nC2,النور');
    expect(screen.queryByText('قيمة غير مقبولة')).toBeNull();
    answers.push({ status: 200, body: result() }, { status: 200, body: result() });
    fireEvent.click(button('فحص الملف'));
    fireEvent.click(await screen.findByRole('button', { name: 'استيراد 1 صف' }));
    await screen.findByText(/تم استيراد 1/);
    expect(calls.map((c) => [c.path, c.body.dryRun])).toEqual([
      ['/v1/imports/customers', true],
      ['/v1/imports/customers', true],
      ['/v1/imports/customers', false],
    ]);
    expect(calls[2]!.body).toEqual({
      dryRun: false,
      fileName: 'data.csv',
      skipExisting: true,
      rows: [{ row: 2, values: { code: 'C2', nameAr: 'النور' } }],
    });
  });

  it('asks for the missing column, and remembers the answer for the same headings', async () => {
    mount();
    await upload('K,Q\nC1,النور');
    expect(button('فحص الملف').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('الاسم بالعربية *'), { target: { value: '1' } });
    expect(button('فحص الملف').disabled).toBe(false);
    answers.push({ status: 200, body: result() });
    fireEvent.click(button('فحص الملف'));
    await screen.findByRole('button', { name: 'استيراد 1 صف' });
    await upload('K,Q\nC9,الهدى');
    expect(screen.getByLabelText<HTMLSelectElement>('الاسم بالعربية *').value).toBe('1');
  });

  it('needs an equity account when opening balances do not balance', async () => {
    nav.params = new URLSearchParams({ type: 'opening-balances' });
    mount();
    await upload('رمز الحساب,مدين,دائن\n1101,100,');
    const totals = { debit: '100.00', credit: '0.00', difference: '100.00' };
    answers.push(
      { status: 200, body: result({ totals }) },
      { status: 200, body: result({ totals, documents: ['j1'] }) },
    );
    fireEvent.click(button('فحص الملف'));
    await screen.findByText('المدين لا يساوي الدائن.');
    expect(button('حفظ كمسودة').disabled).toBe(true);
    const select = screen.getByLabelText<HTMLSelectElement>('الحساب المقابل');
    expect([...select.options].map((o) => o.value)).toEqual(['', 'eq']);
    fireEvent.change(select, { target: { value: 'eq' } });
    fireEvent.click(button('حفظ كمسودة'));
    const link = await screen.findByRole('link', { name: 'فتح المسودة' });
    expect(link.getAttribute('href')).toBe('/accounting/journal/j1');
    expect(calls[1]!.body).toMatchObject({ dryRun: false, offsetAccountId: 'eq' });
  });

  it('takes the first day on Trova with assets, and no offset account', async () => {
    current = access({
      modules: ['fixed_assets'],
      permissions: ['fixed_assets.assets.manage'],
    });
    nav.params = new URLSearchParams({ type: 'assets' });
    mount();
    await upload('Asset Code,Asset Name,Category,Purchase Date,Cost\nA1,سيارة,CARS,2024-01-01,900');
    fireEvent.change(screen.getByLabelText('تاريخ بدء العمل'), {
      target: { value: '2027-01-01' },
    });
    expect(screen.queryByLabelText('الحساب المقابل')).toBeNull();
    answers.push({
      status: 200,
      body: result({ totals: { cost: '900.00', accumulated: '300.00' } }),
    });
    fireEvent.click(button('فحص الملف'));
    await screen.findByText('مجموع مجمع الإهلاك');
    expect(button('استيراد 1 صف').disabled).toBe(false);
    expect(calls[0]).toMatchObject({
      path: '/v1/imports/assets',
      body: { dryRun: true, date: '2027-01-01', skipExisting: true },
    });
  });

  it('offers only what the user may add', async () => {
    mount();
    const select = await screen.findByLabelText<HTMLSelectElement>('نوع البيانات');
    expect([...select.options].map((o) => o.value)).toEqual(['customers', 'opening-balances']);
    cleanup();
    current = access({ permissions: [] });
    mount();
    await waitFor(() => screen.getByText('لا توجد بيانات يمكنك استيرادها'));
  });
});
