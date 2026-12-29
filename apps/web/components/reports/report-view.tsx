'use client';

import Link from 'next/link';
import { useMemo, useState, type CSSProperties } from 'react';
import { api } from '../../lib/api';
import { currencyLabel, formatDate } from '../../lib/format';
import { isEn, nameOf, tr } from '../../lib/i18n';
import { today, toScaled } from '../../lib/ledger';
import { REPORTS_ERRORS } from '../../lib/messages/reports';
import { normalize } from '../../lib/nav';
import type { Column, ReportInfo, Row } from '../../lib/reports';
import { cellText, isNumber, sheetCell } from '../../lib/reports/format';
import { PERIODS, periodRange } from '../../lib/reports/periods';
import { buildXlsx, type SheetCell } from '../../lib/reports/xlsx';
import { useSession } from '../../lib/session';
import { Pending, useLoad } from '../purchases/common';
import { Alert, Empty, Field, SelectField } from '../ui';

interface Answer {
  rows: Row[];
  totals: Row;
  figures: Row;
}
interface Branch {
  id: string;
  nameAr: string;
  nameEn: string;
}
interface Choice {
  from: string;
  to: string;
  branchId: string;
}

/** Rows drawn at first: more make a phone stutter. */
const SHOWN = 1000;

/** Numbers by size, the rest by how it reads; what is missing always comes last. */
function compareCells(a: Row, b: Row, column: Column): number {
  const [x, y] = [a[column.key] ?? null, b[column.key] ?? null];
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  if (isNumber(column) || column.type === 'time') {
    const d = toScaled(String(x)) - toScaled(String(y));
    return d < 0n ? -1 : d > 0n ? 1 : 0;
  }
  if (column.type === 'date') return String(x) < String(y) ? -1 : x === y ? 0 : 1;
  return cellText(x, column).localeCompare(cellText(y, column), isEn() ? 'en' : 'ar');
}

/** Which part of the largest figure this one is, for the bar under it. */
function parts(rows: readonly Row[], key: string | undefined): (row: Row) => string {
  if (!key) return () => '0%';
  const most = Math.max(0, ...rows.map((r) => Number(r[key] ?? 0)));
  return (row) =>
    most ? `${Math.max(0, (Number(row[key] ?? 0) / most) * 100).toFixed(1)}%` : '0%';
}

export function ReportView({
  report,
  from,
  to,
  branchId,
  onChange,
}: Choice & { report: ReportInfo; onChange: (next: Choice) => void }) {
  const { access } = useSession();
  const [query, setQuery] = useState('');
  const [whole, setWhole] = useState(false);
  const [sort, setSort] = useState<{ key: string; down: boolean } | null>(null);
  const ranged = report.period === 'range';
  const wrong = ranged && from > to;

  const catalogue = useLoad(
    () => api<{ reports: { id: string; branches: Branch[] }[] }>('/v1/reports'),
    '',
    REPORTS_ERRORS,
  );
  const branches = catalogue.data?.reports.find((r) => r.id === report.id)?.branches ?? [];
  const address = `${report.id}?${new URLSearchParams({
    ...(ranged ? { from, to } : {}),
    ...(branchId ? { branchId } : {}),
  })}`;
  const loaded = useLoad(
    async () => (wrong ? null : { address, body: await api<Answer>(`/v1/reports/${address}`) }),
    address,
    REPORTS_ERRORS,
  );
  // Never the figures of one period under the dates of another.
  const data = loaded.data?.address === address ? loaded.data.body : null;

  const { columns } = report;
  const rows = useMemo(() => {
    const words = normalize(query).split(' ');
    const found = (data?.rows ?? []).filter((r) => {
      if (!query) return true;
      const hay = normalize(columns.map((c) => cellText(r[c.key], c)).join(' '));
      return words.every((w) => hay.includes(w));
    });
    const column = sort && columns.find((c) => c.key === sort.key);
    if (!column) return found;
    return [...found].sort((a, b) => {
      // Empty cells stay at the end whichever way it is sorted.
      const empty = (r: Row) => (r[column.key] ?? null) === null;
      const d = compareCells(a, b, column);
      return sort.down && !empty(a) && !empty(b) ? -d : d;
    });
  }, [data, columns, query, sort]);
  // A very long table is drawn only when asked for; the file and the totals are of all of it.
  const shown = whole ? rows : rows.slice(0, SHOWN);
  const part = useMemo(() => parts(data?.rows ?? [], report.bar), [data, report.bar]);

  const { company } = access;
  const companyName = company.tradeName ?? company.legalName;
  const branch = branches.find((b) => b.id === branchId);
  const period = ranged
    ? tr('من {from} إلى {to}', { from: formatDate(from), to: formatDate(to) })
    : tr('حتى {day}', { day: formatDate(today()) });
  const money = columns.some((c) => c.type === 'money');
  const subtitle = [
    companyName,
    branch ? nameOf(branch) : branches.length > 1 ? tr('كل الفروع') : '',
    period,
    money ? tr('المبالغ بـ {currency}', { currency: currencyLabel(company.baseCurrency) }) : '',
    // A part of the rows never leaves the screen looking like all of them.
    query.trim() ? tr('نتائج البحث عن: {query}', { query: query.trim() }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const totals = data?.totals ?? {};
  // Totals and figures are of the whole report; under a search they would belong to other rows.
  const figures = query ? [] : (report.figures ?? []);
  const summed = !query && data !== null && data.rows.length > 1 && Object.keys(totals).length > 0;

  function download() {
    if (!data) return;
    const table: SheetCell[][] = [
      [tr(report.title)],
      [subtitle],
      ...figures.map((c) => [tr(c.title), sheetCell(data.figures[c.key], c)]),
      [],
      columns.map((c) => tr(c.title)),
    ];
    const head = table.length - 1;
    table.push(...rows.map((r) => columns.map((c) => sheetCell(r[c.key], c))));
    if (summed) {
      table.push(
        columns.map((c, i) =>
          i === 0 && !(c.key in totals) ? tr('الإجمالي') : sheetCell(totals[c.key], c),
        ),
      );
    }
    const bytes = buildXlsx(table, {
      rtl: !isEn(),
      bold: summed ? [0, head, table.length - 1] : [0, head],
    });
    const url = URL.createObjectURL(
      new Blob([bytes as BlobPart], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `${[report.id, ranged ? `${from}-${to}` : today()].join('-')}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <>
      <div className="t-ph t-report-screen">
        <div>
          <p>
            <Link href="/reports">{tr('كل التقارير')}</Link>
          </p>
          <h1>{tr(report.title)}</h1>
          <p>{tr(report.about)}</p>
        </div>
        <div className="t-row t-push">
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={download}
            disabled={!data?.rows.length}
          >
            {tr('تنزيل Excel')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => window.print()}
            disabled={!data?.rows.length}
          >
            {tr('طباعة أو حفظ PDF')}
          </button>
        </div>
      </div>
      <section className="t-panel t-panel-b t-report-screen">
        {ranged ? (
          <div className="t-seg t-report-periods" role="group" aria-label={tr('الفترة')}>
            {PERIODS.map((p) => {
              const range = periodRange(p.id, today());
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={range.from === from && range.to === to}
                  onClick={() => onChange({ ...range, branchId })}
                >
                  {tr(p.title)}
                </button>
              );
            })}
          </div>
        ) : null}
        <div className="t-report-filters">
          {ranged ? (
            <>
              <Field
                label={tr('من تاريخ')}
                type="date"
                value={from}
                onChange={(e) => e.target.value && onChange({ from: e.target.value, to, branchId })}
              />
              <Field
                label={tr('إلى تاريخ')}
                type="date"
                value={to}
                onChange={(e) => e.target.value && onChange({ from, to: e.target.value, branchId })}
              />
            </>
          ) : null}
          {branches.length > 1 ? (
            <SelectField
              label={tr('الفرع')}
              value={branch ? branchId : ''}
              onChange={(e) => onChange({ from, to, branchId: e.target.value })}
            >
              <option value="">{tr('كل الفروع')}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {nameOf(b)}
                </option>
              ))}
            </SelectField>
          ) : null}
          <Field
            label={tr('بحث في النتائج')}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </section>
      {wrong ? (
        <Alert tone="bad" title={tr('تاريخ النهاية قبل تاريخ البداية.')} />
      ) : !data ? (
        <Pending error={loaded.error} retry={loaded.reload} />
      ) : (
        <div className="t-report-paper">
          <div className="t-report-head">
            <h1>{tr(report.title)}</h1>
            <p>{subtitle}</p>
          </div>
          {figures.length && data.rows.length ? (
            <section className="t-panel t-stats">
              {figures.map((c) => (
                <div className="t-stat" key={c.key}>
                  <span className="t-stat-l">{tr(c.title)}</span>
                  <span className="t-stat-v">
                    <span className="t-num">{cellText(data.figures[c.key], c)}</span>
                  </span>
                </div>
              ))}
            </section>
          ) : null}
          <section className="t-panel">
            {rows.length === 0 ? (
              <Empty
                title={query ? tr('لا توجد نتائج لهذا البحث') : tr('لا توجد بيانات في هذه الفترة')}
                icon="info"
              />
            ) : (
              <div className="t-tablewrap">
                <table className="t-table t-cardlist">
                  <thead>
                    <tr>
                      {columns.map((c) => {
                        const on = sort?.key === c.key;
                        return (
                          <th
                            key={c.key}
                            className={isNumber(c) ? 'n' : undefined}
                            aria-sort={on ? (sort.down ? 'descending' : 'ascending') : undefined}
                          >
                            <button
                              type="button"
                              className="t-report-sort"
                              onClick={() =>
                                // Numbers are first asked for from the largest.
                                setSort({ key: c.key, down: on ? !sort.down : isNumber(c) })
                              }
                            >
                              {tr(c.title)}
                              {on ? (sort.down ? ' ▾' : ' ▴') : ''}
                            </button>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r, i) => (
                      <tr key={i}>
                        {columns.map((c) => {
                          const text = cellText(r[c.key], c);
                          const href = c.href?.(r);
                          return (
                            <td
                              key={c.key}
                              data-label={tr(c.title)}
                              className={isNumber(c) ? 'n' : undefined}
                            >
                              {href ? (
                                <Link href={href}>{text}</Link>
                              ) : isNumber(c) ? (
                                <span className="t-num">{text}</span>
                              ) : (
                                text
                              )}
                              {c.key === report.bar ? (
                                <span
                                  className="t-report-bar"
                                  aria-hidden="true"
                                  style={{ '--part': part(r) } as CSSProperties}
                                />
                              ) : null}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                  {summed ? (
                    <tfoot>
                      <tr>
                        {columns.map((c, i) => (
                          <td
                            key={c.key}
                            data-label={c.key in totals ? tr(c.title) : undefined}
                            className={isNumber(c) ? 'n' : undefined}
                          >
                            {c.key in totals ? (
                              <span className="t-num">{cellText(totals[c.key], c)}</span>
                            ) : i === 0 ? (
                              tr('الإجمالي')
                            ) : null}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  ) : null}
                </table>
                {shown.length < rows.length ? (
                  <p className="t-row">
                    <span>
                      {tr('المعروض أول {n} من {all} صف. الإجمالي وملف Excel للكل.', {
                        n: shown.length,
                        all: rows.length,
                      })}
                    </span>
                    <button
                      type="button"
                      className="t-btn t-btn-secondary t-report-screen"
                      onClick={() => setWhole(true)}
                    >
                      {tr('عرض كل الصفوف')}
                    </button>
                  </p>
                ) : null}
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
