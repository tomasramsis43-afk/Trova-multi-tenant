'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Area, AskDialog } from '../../../../../components/clinic/ask-dialog';
import { clock, CLN, useClinicAccess } from '../../../../../components/clinic/data';
import { IncidentPaper } from '../../../../../components/clinic/incident-paper';
import {
  INCIDENT_EVENT,
  INCIDENT_SEVERITY,
  INCIDENT_STATUS,
  INCIDENT_TYPE,
  type Incident,
  type Member,
} from '../../../../../components/clinic/quality-data';
import {
  errorText,
  grid,
  Pending,
  StatusBadge,
  useLoad,
} from '../../../../../components/purchases/common';
import { Alert, Field, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../../lib/messages/clinic';

/** One incident report, and for quality its review, corrective actions and history. */
export default function IncidentPage() {
  const { id } = useParams<{ id: string }>();
  const { may, writable } = useClinicAccess();
  const file = useLoad(() => api<Incident>(`${CLN}/incidents/${id}`), id, CLINIC_ERRORS);
  const [asking, setAsking] = useState<{ path: string; key: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const r = file.data;
  if (!r) return <Pending error={file.error} retry={file.reload} />;
  const quality = writable && may('quality.manage');
  const open = r.status !== 'closed';
  const review = r.review;

  async function close() {
    setError(null);
    try {
      await api(`${CLN}/incidents/${id}/close`, { method: 'POST', body: {} });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    file.reload();
  }

  const text = (title: string, value: string | null) =>
    value ? (
      <>
        <h3>{title}</h3>
        <p style={{ whiteSpace: 'pre-wrap' }}>{value}</p>
      </>
    ) : null;

  return (
    <>
      <div className="t-ph">
        <h1>
          {tr('تقرير حادث')} <bdi dir="ltr">{r.number}</bdi>
        </h1>
        <div className="t-row t-push" style={{ flexWrap: 'wrap', gap: 8 }}>
          <StatusBadge status={r.status} of={INCIDENT_STATUS} />
          {quality && open ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => void close()}>
              {tr('إغلاق التقرير')}
            </button>
          ) : null}
          {quality && !open ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() =>
                setAsking({ path: `incidents/${id}/reopen`, key: 'reason', title: tr('إعادة فتح') })
              }
            >
              {tr('إعادة فتح')}
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            {tr('طباعة')}
          </button>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-b">
          <p>
            <bdi dir="ltr">{formatDate(r.date)}</bdi> <bdi dir="ltr">{clock(r.minute)}</bdi> ·{' '}
            {r.branch} · {r.place}
          </p>
          <p>
            {tr(INCIDENT_TYPE[r.type])} · {tr(INCIDENT_SEVERITY[r.severity])}
          </p>
          {r.patient ? (
            <p>
              {tr('المريض')}:{' '}
              <Link href={`/clinic/patients/${r.patient.id}`}>
                {r.patient.name} · {r.patient.fileNo}
              </Link>
            </p>
          ) : null}
          <p className="t-muted">
            {tr('كاتب التقرير')}: {r.reporter ?? tr('غير معلن')}
          </p>
          {text(tr('ماذا حدث؟'), r.description)}
          {text(tr('الإجراء الفوري'), r.immediateAction)}
        </div>
      </section>
      {review ? (
        <>
          {quality && open ? (
            <ReviewForm key={r.status} incident={r} onSaved={file.reload} />
          ) : (
            <section className="t-panel">
              <div className="t-panel-b">
                <p>
                  {tr('المكلف بالمراجعة')}: {review.assignee ?? tr('لم يُكلف أحد')}
                </p>
                {text(tr('السبب الجذري'), review.rootCause)}
              </div>
            </section>
          )}
          <section className="t-panel" aria-labelledby="h-actions">
            <div className="t-panel-h">
              <h2 id="h-actions">{tr('الإجراءات التصحيحية')}</h2>
            </div>
            <ul className="t-rows">
              {review.actions.map((a) => (
                <li key={a.id} style={{ flexWrap: 'wrap' }}>
                  <span className="t-grow">
                    <b>{a.text}</b>
                    <small>
                      {a.owner} · <bdi dir="ltr">{formatDate(a.dueDate)}</bdi>
                      {a.doneNote ? ` · ${a.doneNote}` : ''}
                      {a.cancelReason ? ` · ${a.cancelReason}` : ''}
                    </small>
                  </span>
                  {a.doneAt ? (
                    <span className="t-badge is-ok">{tr('نُفذ')}</span>
                  ) : a.cancelledAt ? (
                    <span className="t-badge">{tr('ملغى')}</span>
                  ) : quality ? (
                    <>
                      <button
                        type="button"
                        className="t-btn t-btn-secondary"
                        onClick={() =>
                          setAsking({
                            path: `quality-actions/${a.id}/done`,
                            key: 'note',
                            title: tr('تم التنفيذ'),
                          })
                        }
                      >
                        {tr('تم التنفيذ')}
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost"
                        onClick={() =>
                          setAsking({
                            path: `quality-actions/${a.id}/cancel`,
                            key: 'reason',
                            title: tr('إلغاء الإجراء'),
                          })
                        }
                      >
                        {tr('إلغاء الإجراء')}
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
            {quality && open ? <NewAction id={r.id} onSaved={file.reload} /> : null}
          </section>
          <section className="t-panel" aria-labelledby="h-history">
            <div className="t-panel-h">
              <h2 id="h-history">{tr('سجل المراجعة')}</h2>
            </div>
            <ul className="t-rows">
              {review.events.map((e) => (
                <li key={e.id}>
                  <span className="t-grow">
                    <b>{INCIDENT_EVENT[e.kind] ? tr(INCIDENT_EVENT[e.kind]!) : e.kind}</b>
                    <small style={{ whiteSpace: 'pre-wrap' }}>
                      {e.by} · <bdi dir="ltr">{formatDateTime(e.at)}</bdi>
                      {/* A review's note lists codes it replaced; the others are the user's words. */}
                      {e.note ? `\n${e.note}` : ''}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
      <IncidentPaper incident={r} />
      {asking ? (
        <AskDialog
          title={asking.title}
          path={`${CLN}/${asking.path}`}
          asks={[
            {
              key: asking.key,
              label: asking.key === 'note' ? tr('ماذا تم؟ (اختياري)') : tr('السبب'),
              type: 'long',
              optional: asking.key === 'note',
            },
          ]}
          onClose={() => setAsking(null)}
          onDone={() => {
            setAsking(null);
            file.reload();
          }}
        />
      ) : null}
    </>
  );
}

function useMembers() {
  return useLoad(() => api<Member[]>(`${CLN}/quality-members`), '', CLINIC_ERRORS).data ?? [];
}

function ReviewForm({ incident: r, onSaved }: { incident: Incident; onSaved: () => void }) {
  const members = useMembers();
  const [type, setType] = useState<string>(r.type);
  const [severity, setSeverity] = useState<string>(r.severity);
  const [assignee, setAssignee] = useState(r.review!.assigneeId ?? '');
  const [cause, setCause] = useState(r.review!.rootCause ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/incidents/${r.id}`, {
        method: 'PATCH',
        body: { type, severity, assigneeId: assignee || null, rootCause: cause.trim() || null },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <section className="t-panel" aria-labelledby="h-review">
      <div className="t-panel-h">
        <h2 id="h-review">{tr('المراجعة')}</h2>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        {error ? <Alert tone="bad" title={error} /> : null}
        <div style={grid}>
          <SelectField
            label={tr('نوع الحادث')}
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            {Object.entries(INCIDENT_TYPE).map(([key, text]) => (
              <option key={key} value={key}>
                {tr(text)}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={tr('درجة الخطورة')}
            value={severity}
            onChange={(e) => setSeverity(e.target.value)}
          >
            {Object.entries(INCIDENT_SEVERITY).map(([key, text]) => (
              <option key={key} value={key}>
                {tr(text)}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={tr('المكلف بالمراجعة')}
            value={assignee}
            onChange={(e) => setAssignee(e.target.value)}
          >
            <option value="">{tr('لم يُكلف أحد')}</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.login}
              </option>
            ))}
          </SelectField>
        </div>
        <Area label={tr('السبب الجذري')} max={4000} value={cause} onChange={setCause} />
        <button
          type="button"
          className="t-btn t-btn-primary"
          style={{ justifySelf: 'start' }}
          disabled={busy}
          onClick={() => void save()}
        >
          {tr('حفظ المراجعة')}
        </button>
      </div>
    </section>
  );
}

function NewAction({ id, onSaved }: { id: string; onSaved: () => void }) {
  const members = useMembers();
  const [text, setText] = useState('');
  const [owner, setOwner] = useState('');
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/incidents/${id}/actions`, {
        method: 'POST',
        body: { text: text.trim(), ownerId: owner, dueDate: date },
      });
      setText('');
      setDate('');
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('إجراء تصحيحي جديد')}
          maxLength={1000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <SelectField label={tr('المسؤول')} value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">{tr('اختر')}</option>
          {members.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.login}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('الموعد المستحق')}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>
      <button
        type="button"
        className="t-btn t-btn-secondary"
        style={{ justifySelf: 'start' }}
        disabled={busy || !text.trim() || !owner || !date}
        onClick={() => void save()}
      >
        {tr('إضافة الإجراء')}
      </button>
    </div>
  );
}
