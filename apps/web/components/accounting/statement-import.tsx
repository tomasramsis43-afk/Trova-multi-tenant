'use client';

import { useId, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { tr } from '../../lib/i18n';
import {
  autoMap,
  BANK_STATEMENT,
  findHeader,
  mapRows,
  savedMapping,
  saveMapping,
  type Mapping,
} from '../../lib/import/fields';
import {
  MAX_FILE_BYTES,
  openTable,
  TableError,
  type SheetRow,
  type TableFile,
} from '../../lib/import/table';
import { FILE_ERRORS } from '../../lib/messages/import';
import { Alert, Field, SelectField } from '../ui';

interface OpenFile {
  name: string;
  table: TableFile;
  sheet: string;
  rows: SheetRow[];
  header: number;
}

interface RowError {
  row: number;
  field: string;
}

const grid = {
  display: 'grid',
  gap: 12,
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))',
} as const;

/** Reads a statement file on the device, maps its columns and sends the rows. */
export function StatementImport({
  accountId,
  onDone,
}: {
  accountId: string;
  onDone: (result: { added: number; skipped: number }) => void;
}) {
  const [file, setFile] = useState<OpenFile | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [closing, setClosing] = useState('');
  const [flip, setFlip] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<RowError[]>([]);
  const [busy, setBusy] = useState(false);
  const pickerId = useId();

  const reset = () => {
    setError(null);
    setRowErrors([]);
  };

  function show(next: OpenFile) {
    const headings = next.rows[next.header]?.cells ?? [];
    setFile(next);
    setMapping(savedMapping(BANK_STATEMENT, headings) ?? autoMap(BANK_STATEMENT, headings));
  }

  function openSheet(name: string, table: TableFile, sheet: string) {
    const rows = table.read(sheet);
    show({ name, table, sheet, rows, header: findHeader(BANK_STATEMENT, rows) });
  }

  async function pick(picked: File) {
    reset();
    setFlip(false);
    try {
      if (picked.size > MAX_FILE_BYTES) throw new TableError('FILE_TOO_LARGE');
      const table = openTable(new Uint8Array(await picked.arrayBuffer()));
      openSheet(picked.name, table, table.sheets[0]!);
    } catch (err) {
      setFile(null);
      setError(tr(FILE_ERRORS[err instanceof TableError ? err.problem : 'FILE_BROKEN']!));
    }
  }

  const headings = file?.rows[file.header]?.cells ?? [];
  const rows = file ? mapRows(file.rows, file.header, mapping) : [];
  const hasAmount = 'amount' in mapping || 'debit' in mapping || 'credit' in mapping;
  const ready =
    'date' in mapping &&
    hasAmount &&
    rows.length > 0 &&
    rows.length <= BANK_STATEMENT.maxRows &&
    closing.trim() !== '';

  async function submit(e: FormEvent) {
    e.preventDefault();
    reset();
    setBusy(true);
    try {
      const result = await api<{ added: number; skipped: number }>(
        '/v1/accounting/bank-reconciliation/statements',
        {
          method: 'POST',
          body: {
            accountId,
            fileName: file!.name.trim().slice(0, 255) || 'statement',
            closingBalance: closing.trim(),
            flipSign: flip && 'amount' in mapping,
            rows: rows.map((r) => ({ row: r.row, ...r.values })),
          },
        },
      );
      saveMapping(BANK_STATEMENT, headings, mapping);
      setFile(null);
      setClosing('');
      onDone(result);
    } catch (err) {
      setError(messageFor(err));
      if (err instanceof ApiError) setRowErrors((err.details.errors as RowError[]) ?? []);
    } finally {
      setBusy(false);
    }
  }

  const fieldName = (key: string) => {
    const found = BANK_STATEMENT.fields.find((f) => f.key === key);
    return found ? tr(found.label) : tr('رصيد نهاية الكشف');
  };

  return (
    <section className="t-panel" style={{ marginBottom: 16 }}>
      <div className="t-panel-h">
        <b>{tr('استيراد كشف البنك')}</b>
      </div>
      <form onSubmit={submit}>
        <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
          {error ? <Alert tone="bad" title={error} /> : null}
          {rowErrors.length > 0 ? (
            <ul>
              {rowErrors.slice(0, 10).map((r) => (
                <li key={`${r.row}-${r.field}`}>
                  {r.row === 0
                    ? tr('رصيد نهاية الكشف ليس رقمًا صحيحًا.')
                    : tr('الصف {row}: عمود {field}', { row: r.row, field: fieldName(r.field) })}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="t-field">
            <label className="t-label" htmlFor={pickerId}>
              {tr('ملف الكشف (Excel أو CSV)')}
            </label>
            <input
              id={pickerId}
              className="t-input"
              type="file"
              accept=".xlsx,.csv,.txt"
              disabled={busy}
              style={{ paddingBlock: 8 }}
              onClick={(e) => {
                e.currentTarget.value = '';
              }}
              onChange={(e) => {
                const picked = e.target.files?.[0];
                if (picked) void pick(picked);
              }}
            />
          </div>
          {file ? (
            <>
              <div style={grid}>
                {file.table.sheets.length > 1 ? (
                  <SelectField
                    label={tr('الورقة')}
                    value={file.sheet}
                    onChange={(e) => openSheet(file.name, file.table, e.target.value)}
                  >
                    {file.table.sheets.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </SelectField>
                ) : null}
                <SelectField
                  label={tr('صف العناوين')}
                  value={file.header}
                  onChange={(e) => show({ ...file, header: Number(e.target.value) })}
                >
                  {file.rows.slice(0, 15).map((r, i) => (
                    <option key={r.n} value={i}>
                      {`${r.n}: ${r.cells.filter((c) => c.trim()).join(' | ')}`.slice(0, 80)}
                    </option>
                  ))}
                </SelectField>
                {BANK_STATEMENT.fields.map((f) => (
                  <SelectField
                    key={f.key}
                    label={tr(f.label)}
                    value={mapping[f.key] ?? ''}
                    onChange={(e) => {
                      const next = { ...mapping };
                      delete next[f.key];
                      if (e.target.value !== '') next[f.key] = Number(e.target.value);
                      setMapping(next);
                    }}
                  >
                    <option value="">{tr('— لا يوجد —')}</option>
                    {headings.map((h, i) => (
                      <option key={i} value={i}>
                        {h || tr('عمود {n}', { n: i + 1 })}
                      </option>
                    ))}
                  </SelectField>
                ))}
                <Field
                  label={tr('رصيد نهاية الكشف')}
                  inputMode="decimal"
                  dir="ltr"
                  required
                  value={closing}
                  hint={tr('كما يظهر في كشف البنك بعد آخر حركة')}
                  onChange={(e) => setClosing(e.target.value)}
                />
              </div>
              {'amount' in mapping ? (
                <label className="t-row">
                  <input
                    type="checkbox"
                    checked={flip}
                    onChange={(e) => setFlip(e.target.checked)}
                  />
                  {tr('المبالغ الموجبة في هذا الملف سحب من الحساب')}
                </label>
              ) : (
                <p className="t-muted" style={{ margin: 0 }}>
                  {tr('اربط عمود المبلغ، أو عمودي السحب والإيداع.')}
                </p>
              )}
              <p className="t-muted" style={{ margin: 0 }}>
                {tr('{name}، {count} صفًا', { name: file.name, count: rows.length })}
              </p>
              {rows.length > 0 ? (
                <div className="t-tablewrap">
                  <table className="t-table">
                    <thead>
                      <tr>
                        {BANK_STATEMENT.fields
                          .filter((f) => f.key in mapping)
                          .map((f) => (
                            <th key={f.key}>{tr(f.label)}</th>
                          ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.slice(0, 3).map((r) => (
                        <tr key={r.row}>
                          {BANK_STATEMENT.fields
                            .filter((f) => f.key in mapping)
                            .map((f) => (
                              <td key={f.key}>{r.values[f.key]}</td>
                            ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
        {file ? (
          <div className="t-panel-f">
            <button type="submit" className="t-btn t-btn-primary" disabled={busy || !ready}>
              {tr('استيراد الكشف')}
            </button>
          </div>
        ) : null}
      </form>
    </section>
  );
}
