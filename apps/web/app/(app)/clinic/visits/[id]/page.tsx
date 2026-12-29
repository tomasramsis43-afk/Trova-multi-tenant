'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  CLN,
  useClinicAccess,
  type VisitFile,
  type VisitNote,
} from '../../../../../components/clinic/data';
import { VisitOrders } from '../../../../../components/clinic/visit-orders';
import { ReportDialog } from '../../../../../components/clinic/report-dialog';
import { EmergencyNote } from '../../../../../components/clinic/emergency-note';
import { ServicesPanel } from '../../../../../components/clinic/services-panel';
import { PrescriptionPaper } from '../../../../../components/clinic/prescription-paper';
import { latin } from '../../../../../components/inventory/common';
import { errorText, grid, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert, Field } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { CLINIC_ERRORS } from '../../../../../lib/messages/clinic';
import { tr } from '../../../../../lib/i18n';

export default function ClinicVisitPage() {
  const { id } = useParams<{ id: string }>();
  const file = useLoad(() => api<VisitFile>(`${CLN}/appointments/${id}/visit`), id, CLINIC_ERRORS);
  if (!file.data) return <Pending error={file.error} retry={file.reload} />;
  // Remounted per appointment, so the form starts from what was saved.
  return <VisitForm key={id} file={file.data} />;
}

const VITALS = [
  ['bpSystolic', 'الضغط الانقباضي'],
  ['bpDiastolic', 'الضغط الانبساطي'],
  ['pulse', 'النبض'],
  ['temperature', 'الحرارة'],
  ['oxygen', 'الأكسجين %'],
  ['weight', 'الوزن (كجم)'],
  ['height', 'الطول (سم)'],
] as const;

const TEXTS = [
  ['complaint', 'الشكوى', 2000],
  ['diagnosis', 'التشخيص', 2000],
  ['notes', 'ملاحظات الطبيب', 4000],
] as const;

const RX = [
  ['drug', 'الدواء', 200],
  ['dose', 'الجرعة', 100],
  ['frequency', 'التكرار', 100],
  ['duration', 'المدة', 100],
  ['note', 'تعليمات', 300],
] as const;

type Row = Record<(typeof RX)[number][0], string> & { key: number };

const emptyRow = (key: number): Row => ({
  key,
  drug: '',
  dose: '',
  frequency: '',
  duration: '',
  note: '',
});

function VisitForm({ file }: { file: VisitFile }) {
  const { may, writable } = useClinicAccess();
  const canWrite = may('records.write') && writable;
  const { appointment: a, patient: p, visit: v } = file;
  const [vitals, setVitals] = useState<Record<string, string>>(() =>
    Object.fromEntries(VITALS.map(([k]) => [k, v?.[k]?.toString() ?? ''])),
  );
  const [texts, setTexts] = useState<Record<string, string>>(() =>
    Object.fromEntries(TEXTS.map(([k]) => [k, v?.[k] ?? ''])),
  );
  const [followUp, setFollowUp] = useState(v?.followUpDate ?? '');
  const [rows, setRows] = useState<Row[]>(() =>
    v?.lines.length
      ? v.lines.map((l, i) => ({
          key: i,
          drug: l.drug,
          dose: l.dose ?? '',
          frequency: l.frequency ?? '',
          duration: l.duration ?? '',
          note: l.note ?? '',
        }))
      : [emptyRow(0)],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  /** A lab report open for printing takes the prescription's place on paper. */
  const [report, setReport] = useState<string | null>(null);
  /** What is on the server: the prescription is printed from it, not from the form. */
  const [kept, setKept] = useState<VisitNote | null>(v);
  const bad = VITALS.some(([k]) => vitals[k] !== '' && !/^\d{1,3}(\.\d)?$/.test(vitals[k]!));

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    const note: VisitNote = {
      updatedAt: kept?.updatedAt ?? null,
      ...(Object.fromEntries(
        VITALS.map(([k]) => [k, vitals[k] ? Number(vitals[k]) : null]),
      ) as Pick<VisitNote, (typeof VITALS)[number][0]>),
      complaint: texts.complaint!.trim() || null,
      diagnosis: texts.diagnosis!.trim() || null,
      notes: texts.notes!.trim() || null,
      followUpDate: followUp || null,
      lines: rows
        .filter((r) => r.drug.trim())
        .map((r) => ({
          drug: r.drug.trim(),
          dose: r.dose.trim() || null,
          frequency: r.frequency.trim() || null,
          duration: r.duration.trim() || null,
          note: r.note.trim() || null,
        })),
    };
    try {
      const { updatedAt } = await api<{ updatedAt: string }>(`${CLN}/appointments/${a.id}/visit`, {
        method: 'PUT',
        body: note,
      });
      setKept({ ...note, updatedAt });
      setDirty(false);
      setSaved(true);
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  const edit = (fn: () => void) => {
    setSaved(false);
    setDirty(true);
    fn();
  };

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{p.name}</h1>
          <p className="t-muted">
            {p.fileNo} · {a.doctor} · {formatDate(a.date)}
            {a.reason ? ` · ${a.reason}` : ''}
          </p>
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-ghost" href={`/clinic/patients/${p.id}`}>
            {tr('ملف المريض')}
          </Link>
          {kept?.lines.length ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={dirty}
              title={dirty ? tr('توجد تعديلات لم تُحفظ. احفظ الكشف قبل الطباعة.') : undefined}
              onClick={() => window.print()}
            >
              {tr('طباعة الوصفة الطبية')}
            </button>
          ) : null}
        </div>
      </div>
      {file.emergency ? <EmergencyNote emergency={file.emergency} /> : null}
      {p.allergies ? <Alert tone="bad" title={`${tr('الحساسية')}: ${p.allergies}`} /> : null}
      {p.chronic ? <Alert tone="warn" title={`${tr('أمراض مزمنة')}: ${p.chronic}`} /> : null}
      <fieldset
        disabled={!canWrite}
        style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'grid', gap: 16 }}
      >
        <section className="t-panel">
          <div className="t-panel-h">
            <h2>{tr('العلامات الحيوية')}</h2>
          </div>
          <div className="t-panel-b" style={grid}>
            {VITALS.map(([k, label]) => (
              <Field
                key={k}
                label={tr(label)}
                inputMode="decimal"
                dir="ltr"
                value={vitals[k]}
                onChange={(e) => edit(() => setVitals({ ...vitals, [k]: latin(e.target.value) }))}
              />
            ))}
          </div>
        </section>
        <section className="t-panel">
          <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
            {TEXTS.map(([k, label, max]) => (
              <div key={k} className="t-field">
                <label className="t-label" htmlFor={k}>
                  {tr(label)}
                </label>
                <textarea
                  id={k}
                  className="t-input"
                  rows={3}
                  maxLength={max}
                  value={texts[k]}
                  onChange={(e) => edit(() => setTexts({ ...texts, [k]: e.target.value }))}
                />
              </div>
            ))}
            <Field
              label={tr('موعد المتابعة (اختياري)')}
              type="date"
              value={followUp}
              onChange={(e) => edit(() => setFollowUp(e.target.value))}
            />
          </div>
        </section>
        <section className="t-panel">
          <div className="t-panel-h">
            <h2>{tr('الوصفة الطبية')}</h2>
          </div>
          <div className="t-panel-b">
            {rows.map((r, i) => (
              <div key={r.key} style={grid}>
                {RX.map(([k, label, max]) => (
                  <Field
                    key={k}
                    label={tr(label)}
                    maxLength={max}
                    value={r[k]}
                    onChange={(e) =>
                      edit(() =>
                        setRows(
                          rows.map((x) => (x.key === r.key ? { ...x, [k]: e.target.value } : x)),
                        ),
                      )
                    }
                  />
                ))}
                {rows.length > 1 ? (
                  <button
                    type="button"
                    className="t-linkbtn"
                    aria-label={tr('حذف الدواء {n}', { n: i + 1 })}
                    onClick={() => edit(() => setRows(rows.filter((x) => x.key !== r.key)))}
                  >
                    {tr('حذف')}
                  </button>
                ) : null}
              </div>
            ))}
            {rows.length < 40 ? (
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => edit(() => setRows([...rows, emptyRow(rows.at(-1)!.key + 1)]))}
              >
                {tr('دواء آخر')}
              </button>
            ) : null}
          </div>
        </section>
      </fieldset>
      {error ? <Alert tone="bad" title={error} /> : null}
      {saved ? <Alert tone="info" title={tr('تم الحفظ')} /> : null}
      {canWrite ? (
        <button
          type="button"
          className="t-btn t-btn-primary"
          disabled={busy || bad}
          onClick={() => void save()}
        >
          {tr('حفظ الكشف')}
        </button>
      ) : null}
      <VisitOrders base={`appointments/${a.id}`} canWrite={canWrite} onPrint={setReport} />
      <ServicesPanel
        base={`appointments/${a.id}`}
        open={a.status === 'arrived' || a.status === 'in_room'}
      />
      {report ? (
        <ReportDialog orderId={report} onClose={() => setReport(null)} />
      ) : kept?.lines.length ? (
        <PrescriptionPaper file={file} visit={kept} unsaved={dirty} />
      ) : null}
    </>
  );
}
