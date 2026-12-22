'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import {
  autoMap,
  findHeader,
  IMPORT_TYPES,
  mapRows,
  savedMapping,
  saveMapping,
  templateRows,
  type ImportField,
  type ImportType,
  type Mapping,
} from '../../lib/import/fields';
import {
  MAX_FILE_BYTES,
  openTable,
  TableError,
  writeXlsx,
  type SheetRow,
  type TableFile,
} from '../../lib/import/table';
import { today } from '../../lib/ledger';
import { FILE_ERRORS, IMPORT_ERRORS, ROW_ERRORS } from '../../lib/messages/import';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import type { Account } from '../../lib/types';
import { useMoney } from '../sales/common';
import { Alert, Empty, Field, SelectField } from '../ui';

interface ImportResult {
  total: number;
  ready: number;
  skipped: number;
  errorCount: number;
  errors: { row: number; field: string | null; code: string }[];
  documents: string[];
  totals?: Record<string, string>;
}

interface OpenFile {
  name: string;
  table: TableFile;
  sheet: string;
  rows: SheetRow[];
  /** Index in `rows` of the heading row. */
  header: number;
}

const importMessage = (err: unknown) =>
  (err instanceof ApiError && IMPORT_ERRORS[err.code]) || messageFor(err);

const grid = {
  display: 'grid',
  gap: 12,
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))',
} as const;

function download(name: string, bytes: Uint8Array) {
  const url = URL.createObjectURL(
    new Blob([bytes as BlobPart], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ImportScreen({ initial }: { initial: string | null }) {
  const { access } = useSession();
  const { money } = useMoney();
  const types = IMPORT_TYPES.filter(
    (t) => access.modules.includes(t.module) && can(access, t.permission),
  );
  const [kind, setKind] = useState(() =>
    types.some((t) => t.kind === initial) ? initial! : (types[0]?.kind ?? ''),
  );
  const type = types.find((t) => t.kind === kind);

  const [file, setFile] = useState<OpenFile | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [skipExisting, setSkipExisting] = useState(true);
  const [date, setDate] = useState(today());
  const [offset, setOffset] = useState('');
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [check, setCheck] = useState<ImportResult | null>(null);
  const [done, setDone] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'file' | 'check' | 'write' | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pickerId = useId();
  /** Counts changes, so a check of an earlier file or mapping is not shown for this one. */
  const version = useRef(0);

  const opening = type?.opening ?? false;
  const dated = opening || (type?.dated ?? false);
  useEffect(() => {
    if (!opening) return;
    let stop = false;
    api<Account[]>('/v1/accounting/accounts').then(
      (list) => {
        if (stop) return;
        setAccounts(
          list.filter(
            (a) =>
              a.type === 'equity' && a.isActive && a.isPostable && !a.controlKind && !a.currency,
          ),
        );
      },
      (err) => !stop && setError(messageFor(err)),
    );
    return () => {
      stop = true;
    };
  }, [opening, access.companyId]);

  /** Any change makes the last check worthless. */
  function changed() {
    version.current += 1;
    setCheck(null);
    setDone(null);
    setError(null);
  }

  function show(t: ImportType, next: OpenFile) {
    const headings = next.rows[next.header]?.cells ?? [];
    setFile(next);
    setMapping(savedMapping(t, headings) ?? autoMap(t, headings));
  }

  function openSheet(t: ImportType, name: string, table: TableFile, sheet: string) {
    const rows = table.read(sheet);
    show(t, { name, table, sheet, rows, header: findHeader(t, rows) });
  }

  function reading(fn: () => void) {
    try {
      fn();
    } catch (err) {
      setFile(null);
      setError(FILE_ERRORS[err instanceof TableError ? err.problem : 'FILE_BROKEN']!);
    }
  }

  async function pick(t: ImportType, picked: File) {
    changed();
    if (picked.size > MAX_FILE_BYTES) {
      setFile(null);
      setError(FILE_ERRORS.FILE_TOO_LARGE!);
      return;
    }
    const mine = version.current;
    setBusy('file');
    try {
      const bytes = new Uint8Array(await picked.arrayBuffer());
      if (mine !== version.current) return;
      reading(() => {
        const table = openTable(bytes);
        openSheet(t, picked.name, table, table.sheets[0]!);
      });
    } catch {
      setError(FILE_ERRORS.FILE_BROKEN!);
    } finally {
      setBusy(null);
    }
  }

  if (!type) {
    return (
      <>
        <div className="t-ph">
          <h1>استيراد البيانات</h1>
        </div>
        <Empty title="لا توجد بيانات تقدر تستوردها" icon="info">
          الاستيراد يحتاج صلاحية إضافة نفس البيانات. اطلبها من مدير الشركة.
        </Empty>
      </>
    );
  }

  const headings = file?.rows[file.header]?.cells ?? [];
  const mapped = file ? mapRows(file.rows, file.header, mapping) : [];
  const missing = type.fields.filter((f) => f.required && !(f.key in mapping));
  // Debit and credit are both needed; a name in either language is enough.
  const blocking = missing.filter((f) => f.key !== 'nameAr' || !('nameEn' in mapping));
  const tooMany = mapped.length > type.maxRows;
  const needsOffset =
    type.kind === 'opening-stock' ||
    (type.kind === 'opening-balances' && Number(check?.totals?.difference ?? '0') !== 0);
  const canCheck =
    !!file &&
    !busy &&
    mapped.length > 0 &&
    blocking.length === 0 &&
    !tooMany &&
    (!dated || !!date) &&
    (type.kind !== 'opening-stock' || !!offset);
  const canWrite =
    canCheck && !!check && check.errorCount === 0 && check.ready > 0 && (!needsOffset || !!offset);

  async function send(t: ImportType, dryRun: boolean) {
    const mine = version.current;
    setBusy(dryRun ? 'check' : 'write');
    setError(null);
    try {
      const res = await api<ImportResult>(`/v1/imports/${t.kind}`, {
        method: 'POST',
        body: {
          dryRun,
          ...(file!.name.trim() ? { fileName: file!.name.trim().slice(0, 200) } : {}),
          ...(t.opening
            ? { date, ...(offset ? { offsetAccountId: offset } : {}) }
            : { skipExisting, ...(t.dated ? { date } : {}) }),
          rows: mapped,
        },
      });
      if (mine !== version.current) return;
      saveMapping(t, headings, mapping);
      if (dryRun) setCheck(res);
      else {
        setDone(res);
        setCheck(null);
        setFile(null);
      }
    } catch (err) {
      if (mine !== version.current) return;
      const result = err instanceof ApiError ? (err.details.result as ImportResult) : undefined;
      setCheck(result ?? null);
      setError(importMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const labelOf = (key: string | null) => type.fields.find((f) => f.key === key)?.label ?? '';
  const rowOf = new Map(mapped.map((r) => [r.row, r.values]));

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>استيراد البيانات</h1>
          <p className="t-muted">من Excel أو CSV، أو من ملفات التصدير من برنامجك السابق.</p>
        </div>
      </div>

      {done ? <Done type={type} result={done} /> : null}
      {error ? <Alert tone="bad" title={error} /> : null}

      <section className="t-panel">
        <div className="t-panel-h">
          <h2>1. نوع البيانات والملف</h2>
        </div>
        <div className="t-panel-b" style={{ display: 'grid', gap: 14 }}>
          <div style={grid}>
            <SelectField
              label="نوع البيانات"
              value={type.kind}
              disabled={!!busy}
              onChange={(e) => {
                changed();
                setKind(e.target.value);
                setFile(null);
              }}
            >
              {types.map((t) => (
                <option key={t.kind} value={t.kind}>
                  {t.title}
                </option>
              ))}
            </SelectField>
            <div className="t-field">
              <label className="t-label" htmlFor={pickerId}>
                الملف
              </label>
              <input
                ref={picker}
                id={pickerId}
                key={type.kind}
                className="t-input"
                type="file"
                accept=".xlsx,.csv,.txt"
                disabled={!!busy}
                style={{ paddingBlock: 8 }}
                // Cleared on opening the picker, so the same file can be picked again once corrected.
                onClick={(e) => {
                  e.currentTarget.value = '';
                }}
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  if (picked) void pick(type, picked);
                }}
              />
              <span className="t-hint">
                {file
                  ? `${file.name}، ${mapped.length} صفًا`
                  : `‎.xlsx أو ‎.csv، بحد أقصى ${type.maxRows} صف`}
              </span>
            </div>
          </div>
          <p className="t-muted" style={{ margin: 0 }}>
            {type.about}
          </p>
          <div className="t-row" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() =>
                download(`trova-${type.kind}.xlsx`, writeXlsx(type.title, templateRows(type)))
              }
            >
              تحميل القالب
            </button>
            <span className="t-hint">
              القالب فيه صف مثال، احذفه قبل الرفع. ابدأ بالحسابات ثم العملاء والموردين والأصناف
              والأصول، ثم الأرصدة.
            </span>
          </div>
        </div>
      </section>

      {file ? (
        <section className="t-panel">
          <div className="t-panel-h">
            <h2>2. ربط الأعمدة</h2>
          </div>
          <div className="t-panel-b" style={{ display: 'grid', gap: 14 }}>
            <div style={grid}>
              {file.table.sheets.length > 1 ? (
                <SelectField
                  label="الورقة"
                  value={file.sheet}
                  disabled={!!busy}
                  onChange={(e) => {
                    changed();
                    reading(() => openSheet(type, file.name, file.table, e.target.value));
                  }}
                >
                  {file.table.sheets.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </SelectField>
              ) : null}
              {file.rows.length > 0 ? (
                <SelectField
                  label="صف العناوين"
                  value={file.header}
                  disabled={!!busy}
                  onChange={(e) => {
                    changed();
                    show(type, { ...file, header: Number(e.target.value) });
                  }}
                >
                  {file.rows.slice(0, 15).map((r, i) => (
                    <option key={r.n} value={i}>
                      {`${r.n}: ${r.cells.filter((c) => c.trim()).join('، ')}`.slice(0, 80)}
                    </option>
                  ))}
                </SelectField>
              ) : null}
            </div>
            <div style={grid}>
              {type.fields.map((f) => (
                <ColumnSelect
                  key={f.key}
                  field={f}
                  headings={headings}
                  sample={mapped.find((r) => r.values[f.key])?.values[f.key]}
                  value={mapping[f.key]}
                  disabled={!!busy}
                  onChange={(at) => {
                    changed();
                    setMapping((m) => {
                      const next = { ...m };
                      delete next[f.key];
                      if (at !== null) next[f.key] = at;
                      return next;
                    });
                  }}
                />
              ))}
            </div>
            {blocking.length > 0 ? (
              <Alert tone="warn" title={`اختر عمود: ${blocking.map((f) => f.label).join('، ')}`} />
            ) : mapped.length === 0 ? (
              <Alert tone="warn" title="لا توجد صفوف تحت صف العناوين." />
            ) : tooMany ? (
              <Alert
                tone="warn"
                title={`الملف فيه ${mapped.length} صف، والحد الأقصى ${type.maxRows}. قسّمه إلى أكثر من ملف.`}
              />
            ) : null}

            {dated ? (
              <div style={grid}>
                <Field
                  label={opening ? 'تاريخ الرصيد' : 'تاريخ بدء العمل'}
                  type="date"
                  value={date}
                  disabled={!!busy}
                  hint={
                    opening
                      ? 'أول يوم تبدأ فيه العمل على البرنامج.'
                      : 'أول يوم على البرنامج. الإهلاك يكمل من شهره.'
                  }
                  onChange={(e) => {
                    changed();
                    setDate(e.target.value);
                  }}
                />
                {opening ? (
                  <SelectField
                    label="الحساب المقابل"
                    value={offset}
                    disabled={!!busy}
                    onChange={(e) => {
                      // Balances are checked first: only a difference needs this account.
                      if (type.kind === 'opening-stock') changed();
                      setOffset(e.target.value);
                    }}
                  >
                    <option value="">
                      {type.kind === 'opening-stock'
                        ? 'اختر حساب حقوق ملكية'
                        : 'بدون (الأرصدة متوازنة)'}
                    </option>
                    {(accounts ?? []).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} {a.nameAr}
                      </option>
                    ))}
                  </SelectField>
                ) : null}
              </div>
            ) : null}
            {opening ? null : (
              <label className="t-check">
                <input
                  type="checkbox"
                  checked={skipExisting}
                  disabled={!!busy}
                  onChange={(e) => {
                    changed();
                    setSkipExisting(e.target.checked);
                  }}
                />
                تخطّي الموجود في البرنامج من قبل، بدون تعديله
              </label>
            )}
          </div>
          <div className="t-panel-f">
            <button
              type="button"
              className={`t-btn ${canWrite ? 't-btn-secondary' : 't-btn-primary'}`}
              disabled={!canCheck}
              aria-busy={busy === 'check'}
              onClick={() => void send(type, true)}
            >
              {busy === 'check' ? <span className="t-spin" aria-hidden="true" /> : null}
              فحص الملف
            </button>
            <span className="t-hint">الفحص لا يحفظ شيئًا.</span>
          </div>
        </section>
      ) : null}

      {file && check ? (
        <section className="t-panel" aria-live="polite">
          <div className="t-panel-h">
            <h2>3. نتيجة الفحص</h2>
          </div>
          <div className="t-stats">
            <Stat label="جاهز للاستيراد" value={String(check.ready)} />
            <Stat label="سيُتخطّى" value={String(check.skipped)} />
            <Stat label="أخطاء" value={String(check.errorCount)} />
            {check.totals?.value ? (
              <Stat label="قيمة المخزون" value={money(check.totals.value)} />
            ) : null}
            {check.totals?.cost ? (
              <>
                <Stat label="مجموع التكلفة" value={money(check.totals.cost)} />
                <Stat label="مجموع مجمع الإهلاك" value={money(check.totals.accumulated!)} />
              </>
            ) : null}
            {check.totals?.debit ? (
              <>
                <Stat label="مجموع المدين" value={money(check.totals.debit)} />
                <Stat label="مجموع الدائن" value={money(check.totals.credit!)} />
                <Stat label="الفرق" value={money(check.totals.difference!)} />
              </>
            ) : null}
          </div>
          {check.errorCount > 0 ? (
            <>
              <div className="t-panel-b">
                <Alert tone="bad" title="صحّح هذه الصفوف في ملفك ثم ارفعه من جديد.">
                  {check.errorCount > check.errors.length
                    ? `هذه أول ${check.errors.length} من ${check.errorCount} خطأ.`
                    : null}
                </Alert>
              </div>
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th className="n">الصف</th>
                      <th>العمود</th>
                      <th>القيمة</th>
                      <th>الخطأ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {check.errors.map((e, i) => (
                      <tr key={i}>
                        <td className="n t-num">{e.row}</td>
                        <td>{labelOf(e.field)}</td>
                        <td>
                          <bdi>{(rowOf.get(e.row)?.[e.field ?? ''] ?? '').slice(0, 60) || '—'}</bdi>
                        </td>
                        <td>{ROW_ERRORS[e.code] ?? 'قيمة غير مقبولة'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <>
              {needsOffset && !offset ? (
                <div className="t-panel-b">
                  <Alert tone="warn" title="المدين لا يساوي الدائن.">
                    اختر الحساب المقابل ليُسجَّل عليه الفرق، أو صحّح الملف.
                  </Alert>
                </div>
              ) : null}
              <div className="t-panel-f">
                <button
                  type="button"
                  className="t-btn t-btn-primary"
                  disabled={!canWrite}
                  aria-busy={busy === 'write'}
                  onClick={() => void send(type, false)}
                >
                  {busy === 'write' ? <span className="t-spin" aria-hidden="true" /> : null}
                  {opening ? 'حفظ كمسودة' : `استيراد ${check.ready} صف`}
                </button>
                {check.ready === 0 ? (
                  <span className="t-hint">لا توجد صفوف جديدة لإضافتها.</span>
                ) : null}
              </div>
            </>
          )}
        </section>
      ) : null}
    </>
  );
}

function ColumnSelect({
  field,
  headings,
  sample,
  value,
  disabled,
  onChange,
}: {
  field: ImportField;
  headings: string[];
  sample: string | undefined;
  value: number | undefined;
  disabled: boolean;
  onChange: (at: number | null) => void;
}) {
  return (
    <div>
      <SelectField
        label={field.required ? `${field.label} *` : field.label}
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
      >
        <option value="">غير موجود في الملف</option>
        {headings.map((h, i) => (
          <option key={i} value={i}>
            {h.trim() || `عمود ${i + 1}`}
          </option>
        ))}
      </SelectField>
      <span className="t-hint">
        {sample ? (
          <>
            مثال من الملف: <bdi>{sample.slice(0, 40)}</bdi>
          </>
        ) : (
          field.hint
        )}
      </span>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="t-stat">
      <span className="t-stat-l">{label}</span>
      <span className="t-stat-v t-num">{value}</span>
    </div>
  );
}

function Done({ type, result }: { type: ImportType; result: ImportResult }) {
  const skipped = result.skipped ? ` وتم تخطّي ${result.skipped}.` : '';
  if (!type.opening) {
    return (
      <Alert tone="info" title={`تم استيراد ${result.ready} من ${type.title}.${skipped}`}>
        <Link href={type.href}>عرض {type.title}</Link>
      </Alert>
    );
  }
  return (
    <Alert tone="info" title={`حُفظ ${result.ready} رصيدًا كمسودة.${skipped}`}>
      راجعها ثم رحّلها، فالأرصدة لا تظهر في التقارير قبل الترحيل.{' '}
      {result.documents.map((id, i) => (
        <span key={id}>
          <Link href={`${type.href}/${id}`}>
            {result.documents.length > 1 ? `المسودة ${i + 1}` : 'فتح المسودة'}
          </Link>{' '}
        </span>
      ))}
    </Alert>
  );
}
