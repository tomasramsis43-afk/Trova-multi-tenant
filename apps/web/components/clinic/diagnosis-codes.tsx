'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { MAX_FILE_BYTES, openTable, TableError, type SheetRow } from '../../lib/import/table';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { FILE_ERRORS } from '../../lib/messages/import';
import { DialogButtons, errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN } from './data';

export interface OwnCode {
  id: string;
  code: string;
  nameAr: string | null;
  nameEn: string | null;
  isActive: boolean;
}
interface ImportResult {
  created: number;
  updated: number;
  refused: { row: number; code: string; reason: string }[];
}

const PAGE = 20;
const BATCH = 1000;
const SHOWN = 100;

const COLUMNS = [
  ['code', 'عمود الرمز', /^(icd|code|كود|رمز|الرمز|رمز التشخيص)/i],
  ['nameAr', 'عمود الاسم العربي', /(arab|عرب|التشخيص|الاسم$)/i],
  ['nameEn', 'عمود الاسم الإنجليزي', /(english|desc|title|إنجليز|انجليز)/i],
] as const;
type Column = (typeof COLUMNS)[number][0];

const REASONS: Record<string, string> = {
  CODE_INVALID: 'صيغة الرمز غير صحيحة.',
  NAME_REQUIRED: 'لا يوجد اسم للتشخيص.',
  NAME_TOO_LONG: 'الاسم أطول من 200 حرف.',
  CODE_REPEATED: 'الرمز مكرر في الملف.',
};

/** The facility's own diagnosis codes, on the clinic's setup screen. */
export function DiagnosisCodesPanel() {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const query = new URLSearchParams({
    limit: String(PAGE),
    offset: String(page * PAGE),
    ...(q.trim() ? { q: q.trim() } : {}),
  });
  const list = useLoad(
    () => api<{ total: number; rows: OwnCode[] }>(`${CLN}/diagnosis-codes/own?${query}`),
    String(query),
    CLINIC_ERRORS,
  );
  const [edit, setEdit] = useState<OwnCode | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggle(c: OwnCode) {
    setError(null);
    try {
      await api(`${CLN}/diagnosis-codes/${c.id}`, {
        method: 'PATCH',
        body: { isActive: !c.isActive },
      });
      list.reload();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
  }

  return (
    <section className="t-panel" aria-labelledby="h-codes">
      <div className="t-panel-h">
        <h2 id="h-codes">{tr('رموز التشخيص')}</h2>
        <button type="button" className="t-btn t-btn-ghost t-push" onClick={() => setEdit('new')}>
          {tr('إضافة رمز')}
        </button>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        <p className="t-muted">
          {tr(
            'البرنامج يعرض قائمة قصيرة للتشخيصات الشائعة. استورد القائمة المرخصة لمنشأتك، وتُقدَّم رموزها وأسماؤها على القائمة المدمجة.',
          )}
        </p>
        <Importer onDone={list.reload} />
        {error ? <Alert tone="bad" title={error} /> : null}
        <Field
          label={tr('بحث بالرمز أو الاسم')}
          maxLength={100}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(0);
          }}
        />
        {!list.data ? (
          <Pending error={list.error} retry={list.reload} />
        ) : list.data.rows.length ? (
          <>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
              {list.data.rows.map((c) => (
                <li key={c.id} className="t-row" style={{ flexWrap: 'wrap' }}>
                  <bdi dir="ltr">{c.code}</bdi>
                  <span style={{ flex: '1 1 200px', minWidth: 0 }}>{c.nameAr ?? c.nameEn}</span>
                  {c.isActive ? null : <span className="t-badge is-bad">{tr('موقوف')}</span>}
                  <button type="button" className="t-linkbtn" onClick={() => setEdit(c)}>
                    {tr('تعديل')}
                  </button>
                  <button type="button" className="t-linkbtn" onClick={() => void toggle(c)}>
                    {c.isActive ? tr('إيقاف') : tr('تفعيل')}
                  </button>
                </li>
              ))}
            </ul>
            <div className="t-row">
              <button
                type="button"
                className="t-btn t-btn-ghost"
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >
                {tr('السابق')}
              </button>
              <span className="t-muted">
                <bdi>
                  {page * PAGE + 1}-{page * PAGE + list.data.rows.length} / {list.data.total}
                </bdi>
              </span>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                disabled={(page + 1) * PAGE >= list.data.total}
                onClick={() => setPage(page + 1)}
              >
                {tr('التالي')}
              </button>
            </div>
          </>
        ) : (
          <p className="t-muted">{tr('لا توجد رموز خاصة بالمنشأة بعد.')}</p>
        )}
      </div>
      {edit ? (
        <CodeDialog
          code={edit === 'new' ? undefined : edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

/** A code added by hand goes the way of an imported row; one already there is renamed. */
function CodeDialog({
  code,
  onClose,
  onSaved,
}: {
  code?: OwnCode;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(code?.code ?? '');
  const [nameAr, setNameAr] = useState(code?.nameAr ?? '');
  const [nameEn, setNameEn] = useState(code?.nameEn ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const names = { nameAr: nameAr.trim() || null, nameEn: nameEn.trim() || null };
    try {
      if (code) {
        await api(`${CLN}/diagnosis-codes/${code.id}`, { method: 'PATCH', body: names });
        onSaved();
        return;
      }
      const res = await api<ImportResult>(`${CLN}/diagnosis-codes/import`, {
        method: 'POST',
        body: { rows: [{ code: value.trim(), ...names }] },
      });
      const refused = res.refused[0];
      if (!refused) return onSaved();
      setError(tr(REASONS[refused.reason] ?? refused.reason));
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <Dialog
      title={code ? tr('تعديل رمز') : tr('إضافة رمز')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !value.trim() || !(nameAr.trim() || nameEn.trim())}
          onSave={() => void save()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('الرمز')}
        dir="ltr"
        maxLength={20}
        disabled={Boolean(code)}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <Field
        label={tr('الاسم بالعربية')}
        maxLength={200}
        value={nameAr}
        onChange={(e) => setNameAr(e.target.value)}
      />
      <Field
        label={tr('الاسم بالإنجليزية')}
        maxLength={200}
        dir="ltr"
        value={nameEn}
        onChange={(e) => setNameEn(e.target.value)}
      />
    </Dialog>
  );
}

/** Reads the file on the device, then sends the chosen columns a thousand rows at a time. */
function Importer({ onDone }: { onDone: () => void }) {
  const [rows, setRows] = useState<SheetRow[] | null>(null);
  const [map, setMap] = useState<Record<Column, number>>({ code: 0, nameAr: -1, nameEn: 1 });
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function open(file: File) {
    setError(null);
    setResult(null);
    setRows(null);
    try {
      if (file.size > MAX_FILE_BYTES) throw new TableError('FILE_TOO_LARGE');
      const table = openTable(new Uint8Array(await file.arrayBuffer()));
      const found = table.read(table.sheets[0]!);
      const headings = found[0]?.cells ?? [];
      const guess = (i: 0 | 1 | 2) => headings.findIndex((h) => COLUMNS[i][2].test(h.trim()));
      setMap({
        code: Math.max(0, guess(0)),
        nameAr: guess(1),
        nameEn: guess(2),
      });
      setRows(found);
    } catch (err) {
      setError(
        err instanceof TableError ? tr(FILE_ERRORS[err.problem]!) : tr('تعذرت قراءة الملف.'),
      );
    }
  }

  async function send() {
    const data = rows!.slice(1);
    const at = (r: SheetRow, i: number) => (i < 0 ? '' : (r.cells[i] ?? '')).trim().slice(0, 2000);
    const total: ImportResult = { created: 0, updated: 0, refused: [] };
    setBusy(true);
    setError(null);
    setSent(0);
    try {
      for (let start = 0; start < data.length; start += BATCH) {
        const part = data.slice(start, start + BATCH);
        const res = await api<ImportResult>(`${CLN}/diagnosis-codes/import`, {
          method: 'POST',
          body: {
            rows: part.map((r) => ({
              code: at(r, map.code).slice(0, 100),
              nameAr: at(r, map.nameAr) || null,
              nameEn: at(r, map.nameEn) || null,
            })),
          },
        });
        total.created += res.created;
        total.updated += res.updated;
        // Named by the row the file shows.
        total.refused.push(...res.refused.map((x) => ({ ...x, row: part[x.row]!.n })));
        setSent(start + part.length);
      }
      setRows(null);
    } catch (err) {
      // Batches already taken stay; sending the file again only renames them.
      setError(errorText(err, CLINIC_ERRORS));
    }
    setResult(total);
    setBusy(false);
    onDone();
  }

  const headings = rows?.[0]?.cells ?? [];
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Field
        label={tr('استيراد قائمة من ملف Excel أو CSV')}
        type="file"
        accept=".xlsx,.csv,.tsv,.txt"
        disabled={busy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void open(file);
        }}
      />
      {rows ? (
        <>
          <div style={grid}>
            {COLUMNS.map(([key, label]) => (
              <SelectField
                key={key}
                label={tr(label)}
                value={String(map[key])}
                onChange={(e) => setMap({ ...map, [key]: Number(e.target.value) })}
              >
                <option value="-1">{tr('لا يوجد')}</option>
                {headings.map((h, i) => (
                  <option key={i} value={i}>
                    {h || `#${i + 1}`}
                  </option>
                ))}
              </SelectField>
            ))}
          </div>
          <button
            type="button"
            className="t-btn t-btn-primary"
            style={{ justifySelf: 'start' }}
            disabled={busy || rows.length < 2 || map.code < 0 || (map.nameAr < 0 && map.nameEn < 0)}
            onClick={() => void send()}
          >
            {tr('استيراد {n} صف', { n: rows.length - 1 })}
          </button>
        </>
      ) : null}
      {busy ? <p role="status">{tr('تم إرسال {n} صف', { n: sent })}</p> : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      {result ? (
        <>
          <Alert
            tone={result.refused.length ? 'warn' : 'info'}
            title={tr('أُضيف {created}، وحُدّث {updated}، ورُفض {refused}.', {
              created: result.created,
              updated: result.updated,
              refused: result.refused.length,
            })}
          />
          <ul>
            {result.refused.slice(0, SHOWN).map((r) => (
              <li key={r.row}>
                {tr('الصف')} <bdi>{r.row}</bdi>: <bdi>{r.code}</bdi>{' '}
                {tr(REASONS[r.reason] ?? r.reason)}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
