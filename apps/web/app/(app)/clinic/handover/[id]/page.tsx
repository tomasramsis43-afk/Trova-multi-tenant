'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { clock, CLN } from '../../../../../components/clinic/data';
import {
  HANDOVER_STATUS,
  SEVERITY,
  TEAM,
  type Handover,
  type HandoverPatient,
  type Severity,
} from '../../../../../components/clinic/handover-data';
import { HandoverPaper } from '../../../../../components/clinic/handover-paper';
import {
  ConfirmDialog,
  errorText,
  Pending,
  StatusBadge,
  useLoad,
} from '../../../../../components/purchases/common';
import { Alert, Field, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../../lib/format';
import { isEn, tr } from '../../../../../lib/i18n';
import { MED_ROUTE, NEWS_RISK } from '../../../../../lib/labels';
import { CLINIC_ERRORS } from '../../../../../lib/messages/clinic';

/** Between items of a list on screen. */
const sep = () => (isEn() ? ', ' : '، '); // i18n-ignore: punctuation

type Send = (path: string, body: object, method?: 'POST' | 'PUT') => Promise<boolean>;

/** One handover: what the file said, what the writer added, the tasks and the receiving. */
export default function HandoverPage() {
  const { id } = useParams<{ id: string }>();
  const file = useLoad(() => api<Handover>(`${CLN}/handovers/${id}`), id, CLINIC_ERRORS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  // Patients with something typed and not yet saved: the paper cannot be handed over past them.
  const [unsaved, setUnsaved] = useState<Record<string, boolean>>({});

  const send: Send = async (path, body, method = 'POST') => {
    setBusy(true);
    setError(null);
    let ok = true;
    try {
      await api(`${CLN}/${path}`, { method, body });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      ok = false;
    }
    file.reload();
    setBusy(false);
    return ok;
  };

  const h = file.data;
  if (!h) return <Pending error={file.error} retry={file.reload} />;
  const draft = h.status === 'draft';
  const dirty = h.can.edit && h.patients.some((p) => !p.departed && unsaved[p.rowId]);
  const withoutNote = h.patients.filter((p) => !p.departed && !p.situation).length;
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            {tr('تسليم الوردية')}: {h.ward ?? tr('ملاحظة الطوارئ')}
          </h1>
          <p className="t-muted">
            {tr(TEAM[h.team])} · <bdi>{h.shift}</bdi> · <bdi dir="ltr">{formatDate(h.date)}</bdi>{' '}
            <bdi dir="ltr">{clock(h.minute)}</bdi> · <bdi>{h.writer}</bdi>
          </p>
        </div>
        <div className="t-row t-push" style={{ flexWrap: 'wrap', gap: 8 }}>
          <StatusBadge status={h.status} of={HANDOVER_STATUS} />
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            {tr('طباعة')}
          </button>
          <Link className="t-btn t-btn-ghost" href="/clinic/handover">
            {tr('رجوع')}
          </Link>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {h.receiver ? (
        <Alert
          tone="info"
          title={tr('استلمها {name} في {at}', {
            name: h.receiver,
            at: `\u2068${formatDateTime(h.receivedAt)}\u2069`,
          })}
        />
      ) : null}
      {h.receiveNote ? (
        <p style={{ whiteSpace: 'pre-wrap' }}>
          <b>{tr('ملاحظات المستلم')}:</b> {h.receiveNote}
        </p>
      ) : null}
      {draft && h.notListed ? (
        <Alert
          tone="warn"
          title={tr('في الجناح مرضى ليسوا في القائمة (عددهم {n}). حدّث القائمة.', {
            n: h.notListed,
          })}
        />
      ) : null}
      <div className="t-row" style={{ flexWrap: 'wrap', gap: 8, marginBlock: 8 }}>
        {h.can.edit ? (
          <>
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() => void send(`handovers/${id}/refresh`, {})}
            >
              {tr('تحديث القائمة')}
            </button>
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || dirty}
              onClick={() => setAsking(true)}
            >
              {tr('تسليم الوردية')}
            </button>
          </>
        ) : null}
        {h.can.takeOver ? (
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy}
            onClick={() => void send(`handovers/${id}/take-over`, {})}
          >
            {tr('تولّي كتابة المسودة')}
          </button>
        ) : null}
      </div>

      {dirty ? <Alert tone="warn" title={tr('احفظ ما كتبته قبل تسليم الوردية.')} /> : null}

      <div style={{ display: 'grid', gap: 12 }}>
        {h.patients.length ? (
          h.patients.map((p) => (
            <Patient
              // Filled again from the server after a save.
              key={`${p.rowId}:${p.situation}:${p.severity}:${p.newTasks.length}`}
              p={p}
              handover={h}
              busy={busy}
              send={send}
              onDirty={(value) =>
                setUnsaved((was) => (!!was[p.rowId] === value ? was : { ...was, [p.rowId]: value }))
              }
            />
          ))
        ) : (
          <p className="t-muted">{tr('لا يوجد مرضى في الجناح')}</p>
        )}
      </div>

      {h.can.receive ? (
        <section className="t-panel" style={{ marginTop: 12 }}>
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            <label className="t-field">
              <span className="t-label">{tr('أسئلة أو ملاحظات عند الاستلام (اختياري)')}</span>
              <textarea
                className="t-input"
                rows={3}
                maxLength={4000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="t-btn t-btn-primary"
              style={{ justifySelf: 'start' }}
              disabled={busy}
              onClick={() => void send(`handovers/${id}/receive`, { note: note.trim() || null })}
            >
              {tr('استلام الوردية')}
            </button>
          </div>
        </section>
      ) : null}

      {!draft ? (
        <section className="t-panel" style={{ marginTop: 12 }}>
          <div className="t-panel-h">
            <h2>{tr('الملاحق')}</h2>
          </div>
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            {h.addenda.map((a, i) => (
              <div key={i}>
                <div style={{ whiteSpace: 'pre-wrap' }}>{a.text}</div>
                <span className="t-muted">
                  <bdi>{a.by}</bdi> · <bdi dir="ltr">{formatDateTime(a.at)}</bdi>
                </span>
              </div>
            ))}
            {h.can.addend ? <Addendum id={id} busy={busy} send={send} /> : null}
          </div>
        </section>
      ) : null}

      <HandoverPaper handover={h} />
      {asking ? (
        <ConfirmDialog
          title={tr('تسليم الوردية')}
          confirm={tr('تسليم')}
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            void send(`handovers/${id}/hand-over`, {});
          }}
        >
          {withoutNote ? (
            <Alert tone="warn" title={tr('مرضى دون ملاحظة من الكاتب: {n}', { n: withoutNote })} />
          ) : null}
          <p>{tr('لا تُعدَّل الورقة بعد تسليمها. يُصحَّح ما فيها بملحق.')}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function Addendum({ id, busy, send }: { id: string; busy: boolean; send: Send }) {
  const [text, setText] = useState('');
  return (
    <>
      <label className="t-field">
        <span className="t-label">{tr('ملحق جديد')}</span>
        <textarea
          className="t-input"
          rows={2}
          maxLength={4000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <button
        type="button"
        className="t-btn t-btn-secondary"
        style={{ justifySelf: 'start' }}
        disabled={busy || !text.trim()}
        onClick={() =>
          void send(`handovers/${id}/addenda`, { text: text.trim() }).then(
            (ok) => ok && setText(''),
          )
        }
      >
        {tr('إضافة ملحق')}
      </button>
    </>
  );
}

const Line = ({ label, value }: { label: string; value: string | null }) =>
  value ? (
    <div>
      <b>{label}:</b> <bdi>{value}</bdi>
    </div>
  ) : null;

/** What the file said of a patient, as the screen reads it. */
function Auto({ p }: { p: HandoverPatient }) {
  const a = p.auto;
  const v = a.vitals;
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <Line label={tr('الطبيب')} value={a.doctor} />
      <Line label={tr('سبب الإدخال')} value={a.reason} />
      <Line label={tr('التشخيص')} value={a.diagnoses.join(sep()) || null} />
      <Line label={tr('الحساسية')} value={a.allergies} />
      {a.triage === null ? null : <Line label={tr('مستوى الفرز')} value={String(a.triage)} />}
      {v ? (
        <div>
          <b>{tr('العلامات الحيوية')}:</b>{' '}
          <bdi dir="ltr">
            {[
              v.bp && `BP ${v.bp}`,
              v.pulse !== null && `P ${v.pulse}`,
              v.temperature !== null && `T ${v.temperature}`,
              v.oxygen !== null && `SpO2 ${v.oxygen}%`,
              v.respiration !== null && `RR ${v.respiration}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </bdi>{' '}
          {v.risk ? (
            <span className={`t-badge ${NEWS_RISK[v.risk].tone}`}>
              NEWS2 <bdi>{v.score}</bdi> · {tr(NEWS_RISK[v.risk].text)}
            </span>
          ) : null}{' '}
          <span className="t-muted">
            <bdi dir="ltr">{formatDateTime(v.at)}</bdi>
          </span>
        </div>
      ) : (
        <p className="t-muted">{tr('لا توجد علامات حيوية')}</p>
      )}
      {a.meds.map((m, i) => (
        <div key={i}>
          <bdi>
            {m.drug} {m.dose}
          </bdi>{' '}
          <span className="t-muted">
            {tr(MED_ROUTE[m.route as keyof typeof MED_ROUTE] ?? m.route)}
          </span>{' '}
          {m.late ? (
            <span className="t-badge is-bad">{tr('جرعات متأخرة: {n}', { n: m.late })}</span>
          ) : null}{' '}
          {m.next ? (
            <span className="t-muted">
              {tr('القادمة')} <bdi dir="ltr">{formatDateTime(m.next)}</bdi>
            </span>
          ) : null}
        </div>
      ))}
      <Line label={tr('فحوص بانتظار النتيجة')} value={a.pendingTests.join(sep()) || null} />
      <Line label={tr('نتائج حرجة لم تُطَّلع عليها')} value={a.critical.join(sep()) || null} />
      <Line
        label={tr('العمليات الجراحية')}
        value={a.operations.map((o) => `${o.name} ${formatDate(o.date)}`).join(sep()) || null}
      />
      <Line label={tr('تحويلات مفتوحة')} value={a.referrals.map((r) => r.to).join(sep()) || null} />
    </div>
  );
}

function Patient({
  p,
  handover: h,
  busy,
  send,
  onDirty,
}: {
  p: HandoverPatient;
  handover: Handover;
  busy: boolean;
  send: Send;
  onDirty: (value: boolean) => void;
}) {
  const [situation, setSituation] = useState(p.situation ?? '');
  const [severity, setSeverity] = useState<Severity | ''>(p.severity ?? '');
  const [tasks, setTasks] = useState(() =>
    p.newTasks.map((t) => ({ text: t.text, due: t.dueAt ? local(t.dueAt) : '' })),
  );
  const edit = h.can.edit && !p.departed;
  const written = (text: string, level: string, list: { text: string; due: string }[]): string =>
    JSON.stringify([
      text.trim(),
      level,
      list.filter((t) => t.text.trim()).map((t) => [t.text.trim(), t.due]),
    ]);
  const changed =
    written(situation, severity, tasks) !==
    written(
      p.situation ?? '',
      p.severity ?? '',
      p.newTasks.map((t) => ({ text: t.text, due: t.dueAt ? local(t.dueAt) : '' })),
    );
  useEffect(() => onDirty(changed), [changed]);
  const save = () =>
    send(
      `handovers/${h.id}/patients/${p.rowId}`,
      {
        situation: situation.trim() || null,
        severity: severity || null,
        tasks: tasks
          .filter((t) => t.text.trim())
          .map((t) => ({
            text: t.text.trim(),
            dueAt: t.due ? new Date(t.due).toISOString() : null,
          })),
      },
      'PUT',
    );
  return (
    <section className="t-panel" aria-label={p.auto.patient.name}>
      <div className="t-panel-h" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h2>
          <bdi>{p.auto.patient.name}</bdi>
        </h2>
        <span className="t-muted">
          <bdi dir="ltr">{p.auto.patient.fileNo}</bdi>
          {p.auto.bed ? ` · ${p.auto.bed}` : ''}
        </span>
        {p.severity ? <StatusBadge status={p.severity} of={SEVERITY} /> : null}
        {p.departed ? <span className="t-badge">{tr('غادر الجناح')}</span> : null}
        {p.admissionId ? (
          <Link className="t-linkbtn t-push" href={`/clinic/inpatient/${p.admissionId}`}>
            {tr('ملف المريض')}
          </Link>
        ) : null}
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 10 }}>
        <Auto p={p} />
        {edit ? (
          <>
            <SelectField
              label={tr('الحالة')}
              value={severity}
              onChange={(e) => setSeverity(e.target.value as Severity | '')}
            >
              <option value="">{tr('اختر')}</option>
              {Object.entries(SEVERITY).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v.text)}
                </option>
              ))}
            </SelectField>
            <label className="t-field">
              <span className="t-label">{tr('الوضع الحالي والملخص')}</span>
              <textarea
                className="t-input"
                rows={3}
                maxLength={4000}
                value={situation}
                onChange={(e) => setSituation(e.target.value)}
              />
            </label>
            {tasks.map((t, i) => (
              <div key={i} className="t-row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
                <Field
                  label={tr('مهمة')}
                  maxLength={500}
                  value={t.text}
                  onChange={(e) =>
                    setTasks(tasks.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))
                  }
                />
                <Field
                  label={tr('موعدها (اختياري)')}
                  type="datetime-local"
                  value={t.due}
                  onChange={(e) =>
                    setTasks(tasks.map((x, j) => (j === i ? { ...x, due: e.target.value } : x)))
                  }
                />
                <button
                  type="button"
                  className="t-linkbtn"
                  onClick={() => setTasks(tasks.filter((_, j) => j !== i))}
                >
                  {tr('حذف')}
                </button>
              </div>
            ))}
            <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setTasks([...tasks, { text: '', due: '' }])}
              >
                {tr('إضافة مهمة')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy}
                onClick={() => void save()}
              >
                {tr('حفظ')}
              </button>
            </div>
          </>
        ) : p.situation ? (
          <p style={{ whiteSpace: 'pre-wrap' }}>
            <b>{tr('الوضع الحالي والملخص')}:</b> {p.situation}
          </p>
        ) : null}
        {p.tasks.length ? (
          <ul>
            {p.tasks.map((t) => (
              <li key={t.id} className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <bdi>{t.text}</bdi>
                {t.dueAt ? (
                  <bdi dir="ltr" className="t-muted">
                    {formatDateTime(t.dueAt)}
                  </bdi>
                ) : null}
                {t.doneAt ? (
                  <span className="t-badge is-ok">
                    {tr('تمت')} · <bdi>{t.doneBy}</bdi> ·{' '}
                    <bdi dir="ltr">{formatDateTime(t.doneAt)}</bdi>
                  </span>
                ) : h.can.tick ? (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    disabled={busy}
                    onClick={() => void send(`handover-tasks/${t.id}/done`, {})}
                  >
                    {tr('تم التنفيذ')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

/** A time the server holds, in the browser's clock for a datetime-local field. */
function local(at: string): string {
  const d = new Date(at);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
