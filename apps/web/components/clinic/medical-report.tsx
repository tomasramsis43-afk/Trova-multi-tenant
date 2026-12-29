'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  CLN,
  CONDITION,
  noReturn,
  useClinicAccess,
  type Condition,
  type MedicalReport,
  type ReportDraft,
  type ReportRow,
} from './data';
import { DiagnosisEditor } from './diagnoses';
import { MedicalReportPaper } from './medical-report-paper';

export const REPORT_KIND = { medical: 'التقرير الطبي', discharge: 'تقرير الخروج' } as const;
export type ReportSource = { appointmentId: string } | { admissionId: string };

const TEXTS = [
  ['complaint', 'سبب الزيارة أو الإدخال', 2000],
  ['details', 'التفاصيل أو مسار العلاج', 4000],
  ['operations', 'العمليات الجراحية', 4000],
  ['instructions', 'تعليمات', 4000],
  ['medicines', 'الأدوية بعد الخروج', 4000],
] as const;

/**
 * Buttons that start a report from a visit or a stay, and whatever they open. `onOpen` tells the
 * page to put its own paper away: what is open here is what the browser prints.
 */
export function ReportButtons({
  source,
  kinds,
  disabled,
  title,
  onOpen,
}: {
  source: ReportSource;
  kinds: (keyof typeof REPORT_KIND)[];
  disabled?: boolean;
  title?: string;
  onOpen?: (open: boolean) => void;
}) {
  const { may, writable } = useClinicAccess();
  const [issue, setIssue] = useState<keyof typeof REPORT_KIND | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  if (!writable || !may('records.write') || !may('records.view')) return null;
  return (
    <>
      {kinds.map((kind) => (
        <button
          key={kind}
          type="button"
          className="t-btn t-btn-secondary"
          disabled={disabled}
          title={title}
          onClick={() => {
            setIssue(kind);
            onOpen?.(true);
          }}
        >
          {tr(REPORT_KIND[kind])}
        </button>
      ))}
      {issue ? (
        <IssueDialog
          source={source}
          kind={issue}
          onClose={() => {
            setIssue(null);
            onOpen?.(false);
          }}
          onIssued={(id) => {
            setIssue(null);
            setShown(id);
          }}
        />
      ) : null}
      {shown ? (
        <MedicalReportDialog
          id={shown}
          onClose={() => {
            setShown(null);
            onOpen?.(false);
          }}
        />
      ) : null}
    </>
  );
}

function IssueDialog(props: {
  source: ReportSource;
  kind: keyof typeof REPORT_KIND;
  onClose: () => void;
  onIssued: (id: string) => void;
}) {
  const query = new URLSearchParams({ ...props.source, kind: props.kind });
  const draft = useLoad(
    () => api<ReportDraft>(`${CLN}/report-draft?${query}`),
    String(query),
    CLINIC_ERRORS,
  );
  if (draft.data) return <IssueForm {...props} draft={draft.data} />;
  return (
    <Dialog
      title={tr(REPORT_KIND[props.kind])}
      onClose={props.onClose}
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={props.onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      <Pending error={draft.error} retry={draft.reload} />
    </Dialog>
  );
}

function IssueForm({
  source,
  kind,
  draft,
  onClose,
  onIssued,
}: {
  source: ReportSource;
  kind: keyof typeof REPORT_KIND;
  draft: ReportDraft;
  onClose: () => void;
  onIssued: (id: string) => void;
}) {
  const stay = 'admissionId' in source;
  const [recipient, setRecipient] = useState(draft.recipient);
  const [purpose, setPurpose] = useState('');
  const [texts, setTexts] = useState<Record<string, string>>(() =>
    Object.fromEntries(TEXTS.map(([k]) => [k, draft[k] ?? ''])),
  );
  const [diagnoses, setDiagnoses] = useState(draft.diagnoses);
  const [condition, setCondition] = useState<Condition | ''>(draft.condition ?? '');
  const [followUp, setFollowUp] = useState(draft.followUpDate ?? '');
  const [rest, setRest] = useState('');
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = noReturn(condition);
  const restOk = rest === '' || (/^\d{1,3}$/.test(rest) && +rest >= 1 && +rest <= 365);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const { id } = await api<{ id: string }>(`${CLN}/medical-reports`, {
        method: 'POST',
        body: {
          ...source,
          kind,
          recipient: recipient.trim() || undefined,
          purpose: purpose.trim() || null,
          ...Object.fromEntries(TEXTS.map(([k]) => [k, texts[k]!.trim() || null])),
          diagnoses,
          condition: condition || null,
          followUpDate: done ? null : followUp || null,
          ...(rest && !done ? { restDays: Number(rest), restFrom: from || null } : {}),
        },
      });
      onIssued(id);
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={tr(REPORT_KIND[kind])}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !restOk}
          label={tr('إصدار التقرير')}
          onSave={() => void save()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p className="t-muted">
        {tr('راجع النص قبل الإصدار. لا يُعدّل التقرير بعد إصداره، وإنما يُلغى ويصدر غيره.')}
      </p>
      <Field
        label={tr('موجّه إلى')}
        maxLength={200}
        value={recipient}
        onChange={(e) => setRecipient(e.target.value)}
      />
      <Field
        label={tr('الغرض من التقرير (اختياري)')}
        maxLength={500}
        value={purpose}
        onChange={(e) => setPurpose(e.target.value)}
      />
      <DiagnosisEditor label={tr('التشخيص')} value={diagnoses} onChange={setDiagnoses} />
      {TEXTS.filter(([k]) => stay || k === 'complaint' || k === 'details').map(
        ([k, label, max]) => (
          <div key={k} className="t-field">
            <label className="t-label" htmlFor={`report-${k}`}>
              {tr(label)}
            </label>
            <textarea
              id={`report-${k}`}
              className="t-input"
              rows={3}
              maxLength={max}
              value={texts[k]}
              onChange={(e) => setTexts({ ...texts, [k]: e.target.value })}
            />
          </div>
        ),
      )}
      <div style={grid}>
        {stay ? (
          <SelectField
            label={tr('الحالة عند الخروج')}
            value={condition}
            onChange={(e) => setCondition(e.target.value as Condition | '')}
          >
            <option value="">{tr('غير محددة')}</option>
            {Object.entries(CONDITION).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </SelectField>
        ) : null}
        {done ? null : (
          <>
            <Field
              label={tr('موعد المتابعة (اختياري)')}
              type="date"
              value={followUp}
              onChange={(e) => setFollowUp(e.target.value)}
            />
            <Field
              label={tr('أيام الراحة (اختياري)')}
              inputMode="numeric"
              dir="ltr"
              value={rest}
              onChange={(e) => setRest(latin(e.target.value))}
            />
            {rest ? (
              <Field
                label={tr('الراحة اعتبارًا من')}
                type="date"
                value={from}
                hint={tr('اتركه فارغًا ليبدأ من اليوم.')}
                onChange={(e) => setFrom(e.target.value)}
              />
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** An issued report: reprinted, or cancelled with a reason. While open, it is what prints. */
export function MedicalReportDialog({
  id,
  onClose,
  onCancelled,
}: {
  id: string;
  onClose: () => void;
  onCancelled?: () => void;
}) {
  const { may, writable } = useClinicAccess();
  const report = useLoad(
    () => api<MedicalReport>(`${CLN}/medical-reports/${id}`),
    id,
    CLINIC_ERRORS,
  );
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const r = report.data;

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/medical-reports/${id}/cancel`, {
        method: 'POST',
        body: { reason: reason!.trim() },
      });
      setReason(null);
      report.reload();
      onCancelled?.();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <Dialog
      title={r ? `${tr(REPORT_KIND[r.kind])} ${r.number}` : tr('التقرير الطبي')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!r}
            onClick={() => window.print()}
          >
            {tr('طباعة التقرير')}
          </button>
        </>
      }
    >
      {!r ? (
        <Pending error={report.error} retry={report.reload} />
      ) : (
        <>
          {error ? <Alert tone="bad" title={error} /> : null}
          {r.cancelled ? (
            <Alert tone="bad" title={`${tr('ملغى')}: ${r.cancelReason ?? ''}`} />
          ) : null}
          <p>
            {r.body.patient.name} · {formatDate(r.body.issuedDay)}
          </p>
          {r.cancelled || !writable || !may('records.write') ? null : reason === null ? (
            <button type="button" className="t-linkbtn" onClick={() => setReason('')}>
              {tr('إلغاء التقرير')}
            </button>
          ) : (
            <>
              <Field
                label={tr('سبب الإلغاء')}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy || !reason.trim()}
                onClick={() => void cancel()}
              >
                {tr('تأكيد إلغاء التقرير')}
              </button>
            </>
          )}
          <MedicalReportPaper report={r} />
        </>
      )}
    </Dialog>
  );
}

/** The reports issued for one patient, on the patient's file. */
export function PatientReports({ patientId }: { patientId: string }) {
  const list = useLoad(
    () => api<ReportRow[]>(`${CLN}/medical-reports?patientId=${patientId}`),
    patientId,
    CLINIC_ERRORS,
  );
  const [shown, setShown] = useState<string | null>(null);
  if (!list.data?.length) {
    return list.error ? <Alert tone="bad" title={list.error} /> : null;
  }
  return (
    <section className="t-panel" aria-labelledby="h-reports">
      <div className="t-panel-h">
        <h2 id="h-reports">{tr('التقارير الطبية')}</h2>
      </div>
      <div className="t-panel-b">
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
          {list.data.map((r) => (
            <li key={r.id} className="t-row" style={{ flexWrap: 'wrap' }}>
              <button type="button" className="t-linkbtn" onClick={() => setShown(r.id)}>
                {tr(REPORT_KIND[r.kind])} <bdi>{r.number}</bdi>
              </button>
              <span className="t-muted">
                <bdi>{formatDate(r.issuedDay)}</bdi> · {r.doctor}
              </span>
              {r.cancelled ? <span className="t-badge is-bad">{tr('ملغى')}</span> : null}
            </li>
          ))}
        </ul>
      </div>
      {shown ? (
        <MedicalReportDialog id={shown} onClose={() => setShown(null)} onCancelled={list.reload} />
      ) : null}
    </section>
  );
}
