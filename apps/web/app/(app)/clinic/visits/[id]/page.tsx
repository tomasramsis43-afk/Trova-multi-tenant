'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ApprovalPanel } from '../../../../../components/clinic/approvals';
import { ConsentPanel } from '../../../../../components/clinic/consents';
import { ReferralPanel } from '../../../../../components/clinic/referrals';
import {
  CLN,
  useClinicAccess,
  type VisitFile,
  type VisitNote,
} from '../../../../../components/clinic/data';
import { DiagnosisEditor, diagnosesBody } from '../../../../../components/clinic/diagnoses';
import { ReportButtons } from '../../../../../components/clinic/medical-report';
import { VisitOrders } from '../../../../../components/clinic/visit-orders';
import { ReportDialog } from '../../../../../components/clinic/report-dialog';
import { EmergencyNote } from '../../../../../components/clinic/emergency-note';
import { ServicesPanel } from '../../../../../components/clinic/services-panel';
import { PrescriptionPaper } from '../../../../../components/clinic/prescription-paper';
import { latin } from '../../../../../components/inventory/common';
import {
  ConfirmDialog,
  errorText,
  grid,
  Pending,
  useLoad,
} from '../../../../../components/purchases/common';
import {
  lineOf,
  qtyOk,
  RxLines,
  rowsOf,
  type RxRow,
} from '../../../../../components/clinic/rx-lines';
import { Alert, Field } from '../../../../../components/ui';
import { api, ApiError } from '../../../../../lib/api';
import { useSession } from '../../../../../lib/session';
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
  ['diagnosis', 'ملاحظات التشخيص', 2000],
  ['notes', 'ملاحظات الطبيب', 4000],
] as const;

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
  const [rows, setRows] = useState<RxRow[]>(() => rowsOf(v));
  const [diagnoses, setDiagnoses] = useState(v?.diagnoses ?? []);
  /** A medical report is open: it takes the prescription's place on paper. */
  const [reporting, setReporting] = useState(false);
  const { access } = useSession();
  const pharmacy = access.modules?.includes('pharmacy') ?? false;
  /** The line the patient's allergies stopped the save at. */
  const [warning, setWarning] = useState<{ key: number; drug: string; allergies: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  /** A lab report open for printing takes the prescription's place on paper. */
  const [report, setReport] = useState<string | null>(null);
  /** What is on the server: the prescription is printed from it, not from the form. */
  const [kept, setKept] = useState<VisitNote | null>(v);
  const bad =
    VITALS.some(([k]) => vitals[k] !== '' && !/^\d{1,3}(\.\d)?$/.test(vitals[k]!)) ||
    rows.some((r) => !qtyOk(r.qty));

  async function save(current: RxRow[] = rows) {
    const sent = current.filter((r) => r.drug.trim());
    setWarning(null);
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
      lines: sent.map(lineOf),
      ...diagnosesBody(diagnoses, kept?.diagnoses),
    };
    try {
      const { updatedAt, lines } = await api<{ updatedAt: string; lines?: string[] }>(
        `${CLN}/appointments/${a.id}/visit`,
        { method: 'PUT', body: note },
      );
      // The next save must send back the ids the server now holds.
      const ids = new Map(sent.map((r, i) => [r.key, lines?.[i]]));
      setRows(
        current.map((r) => {
          const id = ids.get(r.key);
          return id ? { ...r, id, state: r.id === id ? (r.state ?? 'none') : 'none' } : r;
        }),
      );
      setKept({ ...note, updatedAt });
      setDirty(false);
      setSaved(true);
    } catch (err) {
      const refused = err instanceof ApiError && err.code === 'ALLERGY_WARNING' ? err : null;
      const row = refused ? sent[Number(refused.details.line)] : undefined;
      if (refused && row) {
        setRows(current);
        setWarning({
          key: row.key,
          drug: String(refused.details.drug),
          allergies: String(refused.details.allergies),
        });
      } else setError(errorText(err, CLINIC_ERRORS));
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
          <ReportButtons
            source={{ appointmentId: a.id }}
            kinds={['medical']}
            disabled={!kept?.updatedAt || dirty}
            title={dirty || !kept?.updatedAt ? tr('احفظ الكشف قبل إصدار التقرير.') : undefined}
            onOpen={setReporting}
          />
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
            <DiagnosisEditor
              label={tr('التشخيص')}
              value={diagnoses}
              disabled={!canWrite}
              onChange={(next) => edit(() => setDiagnoses(next))}
            />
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
            <RxLines
              rows={rows}
              pharmacy={{ on: pharmacy, suggest: pharmacy && canWrite }}
              appointmentId={a.id}
              onChange={(next) => edit(() => setRows(next))}
            />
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
      {warning ? (
        <ConfirmDialog
          title={tr('تنبيه حساسية')}
          confirm={tr('كتابة الدواء رغم الحساسية')}
          danger
          busy={busy}
          onClose={() => setWarning(null)}
          onConfirm={() => {
            const next = rows.map((r) => (r.key === warning.key ? { ...r, allergyAck: true } : r));
            setRows(next);
            void save(next);
          }}
        >
          <Alert
            tone="bad"
            title={tr('الدواء «{drug}» يطابق حساسية مسجّلة للمريض.', { drug: warning.drug })}
          />
          <p>
            {tr('الحساسية')}: <bdi>{warning.allergies}</bdi>
          </p>
        </ConfirmDialog>
      ) : null}
      <VisitOrders base={`appointments/${a.id}`} canWrite={canWrite} onPrint={setReport} />
      <ApprovalPanel source={{ appointmentId: a.id }} onOpen={setReporting} />
      <ConsentPanel source={{ appointmentId: a.id }} onOpen={setReporting} />
      <ReferralPanel source={{ appointmentId: a.id }} onOpen={setReporting} />
      <ServicesPanel
        base={`appointments/${a.id}`}
        open={a.status === 'arrived' || a.status === 'in_room'}
      />
      {report ? (
        <ReportDialog orderId={report} onClose={() => setReport(null)} />
      ) : !reporting && kept?.lines.length ? (
        <PrescriptionPaper file={file} visit={kept} unsaved={dirty} />
      ) : null}
    </>
  );
}
