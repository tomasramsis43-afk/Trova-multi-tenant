'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ConsentPanel } from '../../../../../components/clinic/consents';
import { OverrideDialog } from '../../../../../components/clinic/consent-override';
import { ChecklistStage } from '../../../../../components/clinic/operation-checklist';
import {
  OperationPlanDialog,
  TeamDialog,
} from '../../../../../components/clinic/operation-dialogs';
import {
  ANESTHESIA,
  consentList,
  OPERATION_STATUS,
  operationError,
  SIDE,
  STAGE,
  TEAM_ROLE,
  timeRange,
} from '../../../../../components/clinic/operation-labels';
import { OperationSets } from '../../../../../components/clinic/operation-sets';
import { OperationPaper } from '../../../../../components/clinic/operation-paper';
import { OperationReportForm } from '../../../../../components/clinic/operation-report';
import {
  ageOf,
  CLN,
  GENDER,
  useClinicAccess,
  type OperationFile,
  type Stage,
} from '../../../../../components/clinic/data';
import { ReasonDialog } from '../../../../../components/clinic/stay-common';
import { Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert } from '../../../../../components/ui';
import { api, ApiError } from '../../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../../lib/messages/clinic';

/** One operation: the plan, the team, the safety checklist, start and end, and the report. */
export default function OperationPage() {
  const { id } = useParams<{ id: string }>();
  const { may, writable } = useClinicAccess();
  const file = useLoad(() => api<OperationFile>(`${CLN}/operations/${id}`), id, CLINIC_ERRORS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'plan' | 'team' | 'cancel' | null>(null);
  /** The start or the end a missing consent stopped, for an urgent operation. */
  const [override, setOverride] = useState<'start' | 'done' | null>(null);
  /** A consent is open: nothing else on the page may hold a paper to print. */
  const [consent, setConsent] = useState(false);

  async function send(path: string, body: object, method: 'POST' | 'PUT' = 'POST') {
    setBusy(true);
    setError(null);
    let ok = true;
    try {
      await api(`${CLN}/operations/${id}/${path}`, { method, body });
    } catch (err) {
      setError(operationError(err));
      ok = false;
      if (
        err instanceof ApiError &&
        err.code === 'CONSENT_REQUIRED' &&
        (path === 'start' || path === 'done') &&
        file.data?.urgent &&
        may('records.write')
      ) {
        setOverride(path);
      }
    }
    file.reload();
    setBusy(false);
    return ok;
  }

  const o = file.data;
  if (!o) return <Pending error={file.error} retry={file.reload} />;
  const admitted = o.stay.status === 'admitted' && writable;
  const plans = may('records.write') && writable;
  const signs = admitted && (may('records.write') || may('nursing.write'));
  const scheduled = o.status === 'scheduled';
  const running = o.status === 'in_progress';
  const age = ageOf(o.patient.birthDate, o.today);
  const missing = (s: Stage) => o.missing.includes(s);
  const startBlocked =
    o.date !== o.today
      ? tr('تبدأ العملية في يومها المجدول فقط.')
      : missing('sign_in') || missing('time_out')
        ? tr('وقّع مرحلتي «قبل التخدير» و«الوقفة التأكيدية» أولًا.')
        : null;
  const endBlocked = missing('sign_out') ? tr('وقّع مرحلة «قبل مغادرة غرفة العمليات» أولًا.') : null;
  const facts: [string, string | null][] = [
    [tr('العملية'), o.name],
    [tr('الجرّاح'), o.surgeon.name],
    [tr('اليوم'), formatDate(o.date)],
    [tr('الساعة'), timeRange(o.startMinute, o.durationMinutes) || null],
    [tr('غرفة العمليات'), o.room?.name ?? null],
    [tr('نوع التخدير'), o.anesthesia ? tr(ANESTHESIA[o.anesthesia]) : null],
    [tr('جانب العملية'), o.side ? tr(SIDE[o.side]) : null],
    [tr('وقت البدء'), formatDateTime(o.startedAt) || null],
    [tr('وقت الانتهاء'), formatDateTime(o.endedAt) || null],
    [tr('سبب الإلغاء'), o.cancelReason],
  ];
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{o.patient.name}</h1>
          <p className="t-muted">
            <bdi>{o.patient.fileNo}</bdi> · {o.bed}
            {o.patient.gender ? ` · ${tr(GENDER[o.patient.gender])}` : ''}
            {age === null ? '' : ` · ${tr('{n} سنة', { n: age })}`}
          </p>
        </div>
        <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <Link className="t-btn t-btn-ghost" href={`/clinic/inpatient/${o.stay.id}`}>
            {tr('ملف المريض')}
          </Link>
          <Link className="t-btn t-btn-ghost" href={`/clinic/operations?date=${o.date}`}>
            {tr('رجوع')}
          </Link>
        </div>
      </div>
      {o.patient.allergies ? (
        <Alert tone="bad" title={`${tr('الحساسية')}: ${o.patient.allergies}`} />
      ) : null}
      {error ? <Alert tone="bad" title={error} /> : null}

      <div style={{ display: 'grid', gap: 16 }}>
        <section className="t-panel" aria-labelledby="h-plan">
          <div className="t-panel-h">
            <h2 id="h-plan">{tr('بيانات العملية')}</h2>
            <span className={`t-badge t-push ${OPERATION_STATUS[o.status].tone}`}>
              {tr(OPERATION_STATUS[o.status].text)}
            </span>
          </div>
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            {o.urgent ? (
              <span className="t-badge is-bad" style={{ justifySelf: 'start' }}>
                {tr('عاجلة')}
              </span>
            ) : null}
            {facts
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k}>
                  <b>{k}:</b> <bdi>{v}</bdi>
                </div>
              ))}
            <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {scheduled && plans && admitted ? (
                <>
                  <button
                    type="button"
                    className="t-btn t-btn-secondary"
                    onClick={() => setDialog('plan')}
                  >
                    {tr('تعديل الموعد')}
                  </button>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost"
                    onClick={() => setDialog('cancel')}
                  >
                    {tr('إلغاء العملية')}
                  </button>
                </>
              ) : null}
              {running || o.status === 'done' ? (
                <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
                  {tr('طباعة تقرير العملية')}
                </button>
              ) : null}
            </div>
          </div>
        </section>

        <section className="t-panel" aria-labelledby="h-team">
          <div className="t-panel-h">
            <h2 id="h-team">{tr('الفريق الجراحي')}</h2>
            {(scheduled || running) && plans && admitted ? (
              <button
                type="button"
                className="t-btn t-btn-ghost t-push"
                onClick={() => setDialog('team')}
              >
                {tr('تعديل الفريق')}
              </button>
            ) : null}
          </div>
          <div className="t-panel-b">
            <ul>
              <li>
                <b>{tr('الجرّاح')}:</b> {o.surgeon.name}
              </li>
              {o.team.map((m, i) => (
                <li key={i}>
                  <b>{tr(TEAM_ROLE[m.role])}:</b> {m.name}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {o.consent && o.status !== 'cancelled' ? (
          <>
            {o.consent.override ? (
              <Alert
                tone="warn"
                title={tr('بدأت دون إقرار لضرورة أكّدها {doctors}: {reason}', {
                  doctors: o.consent.override.doctors.join(' · '),
                  reason: o.consent.override.reason,
                })}
              />
            ) : o.consent.required && o.consent.missing.length && scheduled ? (
              <Alert
                tone="warn"
                title={tr('يلزم قبل بدء العملية إقرار موقّع وسارٍ: {list}.', {
                  list: consentList(o.consent.missing),
                })}
              />
            ) : null}
          </>
        ) : null}
        <ConsentPanel
          source={{ operationId: id }}
          procedureName={o.name}
          onOpen={setConsent}
          onChanged={file.reload}
        />

        <OperationSets operationId={id} live={scheduled || running} />

        {o.status === 'cancelled' ? null : (
          <section className="t-panel" aria-labelledby="h-checks">
            <div className="t-panel-h">
              <h2 id="h-checks">{tr('قائمة السلامة الجراحية')}</h2>
            </div>
            <div className="t-panel-b" style={{ display: 'grid', gap: 20 }}>
              {(Object.keys(STAGE) as Stage[]).map((stage) => (
                <ChecklistStage
                  // A changed plan voids the stages, and the forms start empty again.
                  key={`${stage}:${o.date}:${o.room?.id}:${o.procedureId}:${o.side}`}
                  operation={o}
                  stage={stage}
                  open={signs && (stage === 'sign_out' ? running : scheduled)}
                  blocked={
                    stage === 'time_out' && missing('sign_in')
                      ? tr('وقّع مرحلة «قبل التخدير» أولًا.')
                      : null
                  }
                  busy={busy}
                  onSign={(answers, note) =>
                    send('checks', { stage, answers, ...(note ? { note } : {}) })
                  }
                />
              ))}
              {signs && scheduled ? (
                <div style={{ display: 'grid', gap: 8, justifyItems: 'start' }}>
                  <button
                    type="button"
                    className="t-btn t-btn-primary"
                    disabled={busy || startBlocked !== null}
                    onClick={() => void send('start', {})}
                  >
                    {tr('بدء العملية')}
                  </button>
                  {startBlocked ? <span className="t-muted">{startBlocked}</span> : null}
                  {!o.room && may('records.write') ? (
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      disabled={busy || o.date > o.today}
                      onClick={() => void send('done', {})}
                    >
                      {tr('تسجيل العملية كمنفذة دون توقيت')}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {admitted && running && may('records.write') ? (
                <div style={{ display: 'grid', gap: 8, justifyItems: 'start' }}>
                  <button
                    type="button"
                    className="t-btn t-btn-primary"
                    disabled={busy || endBlocked !== null}
                    onClick={() => void send('done', {})}
                  >
                    {tr('إنهاء العملية')}
                  </button>
                  {endBlocked ? <span className="t-muted">{endBlocked}</span> : null}
                </div>
              ) : null}
            </div>
          </section>
        )}

        {running || o.status === 'done' ? (
          <section className="t-panel" aria-labelledby="h-report">
            <div className="t-panel-h">
              <h2 id="h-report">{tr('تقرير العملية')}</h2>
            </div>
            <div className="t-panel-b">
              {plans ? (
                <OperationReportForm
                  // Filled again once a save is read back from the server.
                  key={o.reportAt ?? ''}
                  operation={o}
                  busy={busy}
                  onSave={(body) => send('report', body, 'PUT')}
                />
              ) : (
                <p style={{ whiteSpace: 'pre-wrap' }}>{o.report ?? tr('لم يُكتب التقرير بعد')}</p>
              )}
            </div>
          </section>
        ) : null}
      </div>

      {!consent && (running || o.status === 'done') ? <OperationPaper operation={o} /> : null}
      {override ? (
        <OverrideDialog
          busy={busy}
          onClose={() => setOverride(null)}
          onConfirm={(value) => {
            const path = override;
            setOverride(null);
            void send(path, { override: value });
          }}
        />
      ) : null}
      {dialog === 'plan' ? (
        <OperationPlanDialog
          operation={o}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            file.reload();
          }}
        />
      ) : null}
      {dialog === 'team' ? (
        <TeamDialog
          operation={o}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            file.reload();
          }}
        />
      ) : null}
      {dialog === 'cancel' ? (
        <ReasonDialog
          title={tr('إلغاء العملية')}
          label={tr('سبب الإلغاء')}
          path={`operations/${id}/cancel`}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            file.reload();
          }}
        />
      ) : null}
    </>
  );
}
