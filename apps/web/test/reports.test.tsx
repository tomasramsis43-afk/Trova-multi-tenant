import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({
  me: { user: { id: 'u1' } },
  access: {
    companyId: 'c1',
    company: {
      sector: 'hospital',
      baseCurrency: 'SAR',
      legalName: 'مستشفى النور',
      tradeName: null as string | null,
    },
    isOwner: true,
    modules: ['clinic', 'accounting'],
    permissions: [] as { key: string }[],
  },
}));
vi.mock('../lib/session', () => ({ useSession: () => session }));

import ReportsPage from '../app/(app)/reports/page';
import { ReportView } from '../components/reports/report-view';
import { SCREENS } from '../lib/nav';
import { REPORTS, screenReports, suitsReport } from '../lib/reports';
import { cellText, durationText, sheetCell } from '../lib/reports/format';
import { periodRange } from '../lib/reports/periods';
import { buildXlsx, columnName } from '../lib/reports/xlsx';

// By a path tsc does not follow: the server's sources are checked with its own settings.
const registry = resolve(process.cwd(), '../api/src/reports/registry.ts');
const { REPORTS: SERVER } = (await import(/* @vite-ignore */ registry)) as {
  REPORTS: { id: string; period: 'range' | 'now'; needs: string[]; sums?: string[] }[];
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const answers = (bodies: Record<string, unknown>) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      path in bodies
        ? new Response(JSON.stringify(bodies[path]))
        : new Response('{"code":"X"}', { status: 500 }),
    ),
  );

describe('the catalogue', () => {
  it('describes exactly the reports of the server', () => {
    expect(REPORTS.map((r) => r.id).sort()).toEqual(SERVER.map((r) => r.id).sort());
    for (const s of SERVER) {
      const r = REPORTS.find((x) => x.id === s.id)!;
      expect([r.id, r.period]).toEqual([s.id, s.period]);
      const keys = r.columns.map((c) => c.key);
      expect(new Set(keys).size).toBe(keys.length);
      // A total with no column would never be seen.
      expect((s.sums ?? []).filter((k) => !keys.includes(k))).toEqual([]);
      if (r.bar) expect(keys).toContain(r.bar);
    }
  });

  it('shows the reports page to whoever may open one of them', () => {
    const page = SCREENS.find((s) => s.id === 'activity-reports')!;
    for (const s of SERVER) expect(s.needs.some((n) => page.anyOf!.includes(n))).toBe(true);
  });

  it('leaves out the reports of another line of business', () => {
    const beds = REPORTS.find((r) => r.id === 'clinic-occupancy')!;
    const clinic = {
      ...session.access,
      company: { ...session.access.company, sector: 'clinic' },
    } as never;
    expect(suitsReport(beds, session.access as never)).toBe(true);
    expect(suitsReport(beds, clinic)).toBe(false);
    expect(screenReports(clinic).map((r) => r.screen)).not.toContain('hotel-report');
    const subcontracts = REPORTS.find((r) => r.id === 'proj-subcontracts')!;
    expect(suitsReport(subcontracts, clinic)).toBe(false);
  });
});

describe('periods and cells', () => {
  it('works out the days of each period', () => {
    const at = (id: Parameters<typeof periodRange>[0], today: string) =>
      Object.values(periodRange(id, today)).join(' ');
    expect(at('yesterday', '2027-01-01')).toBe('2026-12-31 2026-12-31');
    expect(at('lastMonth', '2027-01-15')).toBe('2026-12-01 2026-12-31');
    expect(at('lastMonth', '2028-03-31')).toBe('2028-02-01 2028-02-29');
    expect(at('quarter', '2026-12-29')).toBe('2026-10-01 2026-12-29');
    // 29 December 2026 is a Tuesday; the week began on Sunday.
    expect(at('week', '2026-12-29')).toBe('2026-12-27 2026-12-29');
  });

  it('reads each kind of cell', () => {
    const c = (type: never, value: never) => cellText(value, { key: 'k', title: 't', type });
    expect(c('money' as never, '1234.5' as never)).toBe('1,234.50');
    expect(c('qty' as never, '10.0000' as never)).toBe('10');
    expect(c('qty' as never, '100' as never)).toBe('100');
    expect(c('count' as never, 0 as never)).toBe('0');
    expect(c('percent' as never, '12.5' as never)).toBe('12.5%');
    expect(c('time' as never, 545 as never)).toBe('09:05');
    expect(c('money' as never, null as never)).toBe('—');
    expect(durationText(1500)).toBe('1 ي 1 س');
    expect(sheetCell('7.50', { key: 'k', title: 't', type: 'money' })).toEqual({ number: '7.50' });
    // A phone number is text, and keeps its first zero.
    expect(sheetCell('0501', { key: 'k', title: 't' })).toBe('0501');
  });
});

describe('the Excel file', () => {
  it('keeps numbers as numbers and never makes a formula of a name', () => {
    const files = unzipSync(
      buildXlsx([['الاسم', 'المبلغ'], ['=1+1 <b>&', { number: '12.50' }], [], ['x', null]], {
        rtl: true,
        bold: [0],
      }),
    );
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('rightToLeft="1"');
    expect(sheet).toContain('<v>12.50</v>');
    expect(sheet).toContain('=1+1 &lt;b&gt;&amp;</t>');
    expect(sheet).not.toContain('<f>');
    expect(new DOMParser().parseFromString(sheet, 'text/xml').querySelector('parsererror')).toBe(
      null,
    );
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
  });
});

describe('the pages', () => {
  it('lists what the server opens, and finds one by name', async () => {
    answers({
      '/v1/reports': { reports: [{ id: 'clinic-daily' }, { id: 'clinic-debts' }] },
    });
    await act(async () => {
      render(<ReportsPage />);
    });
    expect(screen.getByRole('link', { name: /الحركة اليومية/ }).getAttribute('href')).toBe(
      '/reports/clinic-daily',
    );
    expect(screen.queryByRole('link', { name: /أداء الأطباء/ })).toBe(null);
    fireEvent.change(screen.getByLabelText('ابحث عن تقرير'), { target: { value: 'المتبقيه' } });
    expect(screen.queryByRole('link', { name: /الحركة اليومية/ })).toBe(null);
    expect(screen.getByRole('link', { name: /المتبقية على المرضى/ })).toBeTruthy();
  });

  const report = REPORTS.find((r) => r.id === 'clinic-daily')!;
  const day = (d: string, seen: number, net: string) => ({
    day: d,
    booked: 9,
    seen,
    newPatients: 1,
    cancelled: 0,
    noShow: 0,
    net,
  });
  const show = async (props: Partial<Parameters<typeof ReportView>[0]> = {}) => {
    const onChange = vi.fn();
    await act(async () => {
      render(
        <ReportView
          report={report}
          from="2026-12-01"
          to="2026-12-02"
          branchId=""
          onChange={onChange}
          {...props}
        />,
      );
    });
    return onChange;
  };
  const bodies = {
    '/v1/reports': {
      reports: [
        {
          id: 'clinic-daily',
          branches: [
            { id: 'b1', nameAr: 'الرياض', nameEn: 'Riyadh' },
            { id: 'b2', nameAr: 'جدة', nameEn: 'Jeddah' },
          ],
        },
      ],
    },
    '/v1/reports/clinic-daily?from=2026-12-01&to=2026-12-02': {
      rows: [day('2026-12-01', 3, '900.00'), day('2026-12-02', 5, '1000.00')],
      totals: { seen: 8, net: '1900.00' },
      figures: {},
    },
  };

  it('shows the rows with the server’s totals, sorted by size and searched', async () => {
    answers(bodies);
    const onChange = await show();
    const body = () => screen.getAllByRole('rowgroup')[1]!;
    expect(screen.getByText('1,900.00')).toBeTruthy();
    // 900 and 1000 are told apart by size, not by their first digit.
    fireEvent.click(screen.getByRole('button', { name: 'صافي الإيراد' }));
    expect(within(body()).getAllByRole('row')[0]!.textContent).toContain('1,000.00');
    fireEvent.click(screen.getByRole('button', { name: /صافي الإيراد/ }));
    expect(within(body()).getAllByRole('row')[0]!.textContent).toContain('900.00');
    // The totals are of all the rows, so a search hides them.
    fireEvent.change(screen.getByLabelText('بحث في النتائج'), { target: { value: '1,000' } });
    expect(within(body()).getAllByRole('row')).toHaveLength(1);
    expect(screen.queryByText('1,900.00')).toBe(null);
    fireEvent.change(screen.getByLabelText('الفرع'), { target: { value: 'b2' } });
    expect(onChange).toHaveBeenCalledWith({
      from: '2026-12-01',
      to: '2026-12-02',
      branchId: 'b2',
    });
  });

  it('asks nothing for a period that ends before it begins', async () => {
    answers(bodies);
    await show({ from: '2026-12-05' });
    expect(screen.getByText('تاريخ النهاية قبل تاريخ البداية.')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.map((c) => c[0])).toEqual(['/v1/reports']);
  });
});
