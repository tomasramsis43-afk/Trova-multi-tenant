'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, grid, Pending, StatusBadge, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, GENDER, useClinicAccess, useDoctors } from './data';
import { ReferralPaper } from './referral-paper';
import { useSend } from './stay-common';

export interface Referral {
  id: string;
  kind: 'consultation' | 'transfer';
  urgency: 'routine' | 'urgent' | 'emergency';
  status: 'sent' | 'accepted' | 'declined' | 'answered' | 'cancelled';
  appointmentId: string | null;
  admissionId: string | null;
  patient: {
    id: string;
    name: string;
    fileNo: string;
    age: number | null;
    gender: 'male' | 'female' | null;
  };
  from: string;
  to: string;
  department: boolean;
  outside: boolean;
  reason: string;
  summary: string | null;
  sentAt: string;
  waitingMinutes: number | null;
  acceptedBy: string | null;
  acceptedAt: string | null;
  newAppointmentId: string | null;
  declineReason: string | null;
  cancelReason: string | null;
  opinion: string | null;
  recommendations: string | null;
  answeredAt: string | null;
  answeredBy: string | null;
  unseen: boolean;
  addenda: { text: string; at: string; by: string | null }[];
  can: { accept: boolean; answer: boolean; cancel: boolean; addend: boolean };
}
export interface Inbox {
  doctor: boolean;
  unread: number;
  incoming: Referral[];
  answers: Referral[];
}
export type ReferralSource = { appointmentId: string } | { admissionId: string };

export const REFERRAL_KIND = { consultation: 'استشارة', transfer: 'نقل الرعاية' } as const;
export const URGENCY = {
  routine: { text: 'عادية', tone: '' },
  urgent: { text: 'عاجلة', tone: 'is-warn' },
  emergency: { text: 'طارئة', tone: 'is-bad' },
} as const;
export const REFERRAL_STATUS: Record<Referral['status'], { text: string; tone: string }> = {
  sent: { text: 'بانتظار الرد', tone: 'is-warn' },
  accepted: { text: 'مقبولة', tone: 'is-info' },
  declined: { text: 'مرفوضة', tone: 'is-bad' },
  answered: { text: 'تم الرد', tone: 'is-ok' },
  cancelled: { text: 'ملغاة', tone: '' },
};

/** Who asked whom, each name kept in its own direction. */
const way = (r: Referral) =>
  tr('من {from} إلى {to}', { from: `\u2068${r.from}\u2069`, to: `\u2068${r.to}\u2069` });

function waiting(minutes: number): string {
  if (minutes < 60) return tr('ينتظر منذ {n} دقيقة', { n: minutes });
  if (minutes < 1440) return tr('ينتظر منذ {n} ساعة', { n: Math.floor(minutes / 60) });
  return tr('ينتظر منذ {n} يومًا', { n: Math.floor(minutes / 1440) });
}

function Row({ r, patient, open }: { r: Referral; patient: boolean; open: (id: string) => void }) {
  return (
    <li className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
      <b>
        {patient ? (
          <>
            <bdi>{r.patient.name}</bdi> · <bdi dir="ltr">{r.patient.fileNo}</bdi>
          </>
        ) : (
          tr(REFERRAL_KIND[r.kind])
        )}
      </b>
      <span className="t-muted">{way(r)}</span>
      <StatusBadge status={r.urgency} of={URGENCY} />
      <StatusBadge status={r.status} of={REFERRAL_STATUS} />
      {r.unseen ? <span className="t-badge is-info">{tr('رد جديد')}</span> : null}
      {r.waitingMinutes !== null && !r.outside ? (
        <span className="t-muted">{waiting(r.waitingMinutes)}</span>
      ) : null}
      <button type="button" className="t-btn t-btn-ghost" onClick={() => open(r.id)}>
        {tr('فتح')}
      </button>
    </li>
  );
}

/** The referrals of one visit or stay, and a new one. Nothing from a server without them. */
export function ReferralPanel({
  source,
  onOpen,
  onChanged,
}: {
  source: ReferralSource;
  /** A referral with its own paper is open: the page puts its paper away. */
  onOpen?: (open: boolean) => void;
  onChanged?: () => void;
}) {
  const { may, writable } = useClinicAccess();
  const query = new URLSearchParams(source as Record<string, string>).toString();
  const rows = useLoad(() => api<Referral[]>(`${CLN}/referrals?${query}`), query, CLINIC_ERRORS);
  const [shown, setShown] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const show = (id: string | null) => {
    setShown(id);
    onOpen?.(id !== null);
  };
  const changed = () => {
    rows.reload();
    onChanged?.();
  };
  if (!Array.isArray(rows.data)) return null;
  return (
    <section className="t-panel" aria-label={tr('التحويل والاستشارات')}>
      <div className="t-panel-h">
        <h2>{tr('التحويل والاستشارات')}</h2>
        {writable && may('records.write') && may('records.view') ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            onClick={() => setAdding(true)}
          >
            {tr('تحويل جديد')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b">
        {rows.data.length ? (
          <ul>
            {rows.data.map((r) => (
              <Row key={r.id} r={r} patient={false} open={show} />
            ))}
          </ul>
        ) : (
          <p className="t-muted">{tr('لا توجد تحويلات')}</p>
        )}
      </div>
      {adding ? (
        <SendDialog
          source={source}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            changed();
          }}
        />
      ) : null}
      {shown ? <ReferralDialog id={shown} onClose={() => show(null)} onChanged={changed} /> : null}
    </section>
  );
}

/** «التحويلات الواردة»: what waits for this doctor, and the answers not yet opened. */
export function ReferralsInbox() {
  const box = useLoad(() => api<Inbox>(`${CLN}/referrals/inbox`), '', CLINIC_ERRORS);
  const [shown, setShown] = useState<string | null>(null);
  const data = box.data;
  if (!data || !Array.isArray(data.incoming)) return null;
  if (!data.doctor && !data.answers.length) return null;
  return (
    <section className="t-panel" aria-labelledby="h-inbox" style={{ marginBottom: 12 }}>
      <div className="t-panel-h">
        <h2 id="h-inbox">{tr('التحويلات الواردة')}</h2>
        {data.unread ? (
          <span className="t-badge is-warn t-push">{tr('الجديدة: {n}', { n: data.unread })}</span>
        ) : null}
      </div>
      <div className="t-panel-b">
        {data.incoming.length ? (
          <ul>
            {data.incoming.map((r) => (
              <Row key={r.id} r={r} patient open={setShown} />
            ))}
          </ul>
        ) : (
          <p className="t-muted">{tr('لا توجد تحويلات بانتظارك')}</p>
        )}
        {data.answers.length ? (
          <>
            <h3 style={{ fontSize: 16 }}>{tr('ردود لم تطّلع عليها')}</h3>
            <ul>
              {data.answers.map((r) => (
                <Row key={r.id} r={r} patient open={setShown} />
              ))}
            </ul>
          </>
        ) : null}
      </div>
      {shown ? (
        <ReferralDialog id={shown} onClose={() => setShown(null)} onChanged={box.reload} />
      ) : null}
    </section>
  );
}

function SendDialog({
  source,
  onClose,
  onSaved,
}: {
  source: ReferralSource;
  onClose: () => void;
  onSaved: () => void;
}) {
  const query = new URLSearchParams(source as Record<string, string>).toString();
  const draft = useLoad(
    () => api<{ summary: string; providerId: string }>(`${CLN}/referrals/draft?${query}`),
    query,
    CLINIC_ERRORS,
  );
  const doctors = useDoctors();
  const [target, setTarget] = useState<'doctor' | 'department' | 'outside'>('doctor');
  const [to, setTo] = useState('');
  const [kind, setKind] = useState<Referral['kind']>('consultation');
  const [urgency, setUrgency] = useState<Referral['urgency']>('routine');
  const [reason, setReason] = useState('');
  const [summary, setSummary] = useState<string | null>(null);
  const { busy, error, run } = useSend();
  const active = Array.isArray(doctors.data) ? doctors.data.filter((d) => d.isActive) : [];
  const departments = [...new Map(active.map((d) => [d.department.id, d.department.name]))];
  const text = summary ?? draft.data?.summary ?? '';
  const key = { doctor: 'providerId', department: 'departmentId', outside: 'facility' }[target];
  return (
    <Dialog
      title={tr('تحويل جديد')}
      wide
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !draft.data || !to.trim() || !reason.trim()}
          label={tr('إرسال')}
          onSave={() =>
            void run('referrals', {
              ...source,
              [key]: to.trim(),
              kind,
              urgency,
              reason: reason.trim(),
              summary: text.trim() || null,
            }).then((ok) => ok && onSaved())
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!draft.data ? <Pending error={draft.error} retry={draft.reload} /> : null}
      <div style={grid}>
        <SelectField
          label={tr('الجهة')}
          value={target}
          onChange={(e) => {
            setTarget(e.target.value as typeof target);
            setTo('');
          }}
        >
          <option value="doctor">{tr('طبيب من أطبائنا')}</option>
          <option value="department">{tr('قسم من أقسامنا')}</option>
          <option value="outside">{tr('منشأة خارجية')}</option>
        </SelectField>
        {target === 'outside' ? (
          <Field
            label={tr('اسم المنشأة')}
            maxLength={200}
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        ) : (
          <SelectField
            label={target === 'doctor' ? tr('الطبيب') : tr('القسم')}
            value={to}
            onChange={(e) => setTo(e.target.value)}
          >
            <option value="">{tr('اختر')}</option>
            {target === 'doctor'
              ? active
                  .filter((d) => d.id !== draft.data?.providerId)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} · {d.department.name}
                    </option>
                  ))
              : departments.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
          </SelectField>
        )}
        <SelectField
          label={tr('النوع')}
          value={kind}
          onChange={(e) => setKind(e.target.value as Referral['kind'])}
        >
          <option value="consultation">{tr('استشارة (يبقى المريض معي)')}</option>
          <option value="transfer">{tr('نقل الرعاية')}</option>
        </SelectField>
        <SelectField
          label={tr('درجة الاستعجال')}
          value={urgency}
          onChange={(e) => setUrgency(e.target.value as Referral['urgency'])}
        >
          {Object.entries(URGENCY).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v.text)}
            </option>
          ))}
        </SelectField>
      </div>
      <Area label={tr('سبب التحويل أو السؤال')} max={2000} value={reason} onChange={setReason} />
      <Area label={tr('الملخص السريري')} max={4000} rows={6} value={text} onChange={setSummary} />
    </Dialog>
  );
}

function Area({
  label,
  value,
  onChange,
  max,
  rows = 3,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  max: number;
  rows?: number;
}) {
  return (
    <label className="t-field">
      <span className="t-label">{label}</span>
      <textarea
        className="t-input"
        rows={rows}
        maxLength={max}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function ReferralDialog({
  id,
  onClose,
  onChanged,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const file = useLoad(() => api<Referral>(`${CLN}/referrals/${id}`), id, CLINIC_ERRORS);
  const { may, writable } = useClinicAccess();
  const [step, setStep] = useState<'accept' | 'decline' | 'cancel' | 'answer' | 'addend' | null>(
    null,
  );
  const r = file.data;
  // Opening an answer marks it read, so the list behind is read again on the way out.
  const close = () => {
    onChanged();
    onClose();
  };
  const done = () => {
    setStep(null);
    file.reload();
    onChanged();
  };
  if (r && step) return <Act r={r} step={step} onClose={() => setStep(null)} onSaved={done} />;
  const writes = writable && may('records.write');
  return (
    <Dialog
      title={r ? tr(REFERRAL_KIND[r.kind]) : tr('التحويل')}
      wide
      onClose={close}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={close}>
            {tr('إغلاق')}
          </button>
          {r?.outside ? (
            <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
              {tr('طباعة خطاب التحويل')}
            </button>
          ) : null}
        </>
      }
    >
      {!r ? (
        <Pending error={file.error} retry={file.reload} />
      ) : (
        <>
          <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <StatusBadge status={r.urgency} of={URGENCY} />
            <StatusBadge status={r.status} of={REFERRAL_STATUS} />
          </div>
          <p>
            <b>
              <bdi>{r.patient.name}</bdi>
            </b>{' '}
            · <bdi dir="ltr">{r.patient.fileNo}</bdi>
            {r.patient.gender ? ` · ${tr(GENDER[r.patient.gender])}` : ''}
            {r.patient.age === null ? '' : ` · ${tr('{n} سنة', { n: r.patient.age })}`}
          </p>
          <p className="t-muted">
            {way(r)} · <bdi dir="ltr">{formatDateTime(r.sentAt)}</bdi>
          </p>
          <Text label={tr('سبب التحويل أو السؤال')} value={r.reason} />
          <Text label={tr('الملخص السريري')} value={r.summary} />
          {r.acceptedBy ? <Text label={tr('قبلها')} value={r.acceptedBy} /> : null}
          <Text label={tr('سبب الرفض')} value={r.declineReason} />
          <Text label={tr('سبب الإلغاء')} value={r.cancelReason} />
          <Text label={tr('الرأي')} value={r.opinion} />
          <Text label={tr('التوصيات')} value={r.recommendations} />
          {r.answeredBy ? (
            <p className="t-muted">
              <bdi>{r.answeredBy}</bdi> · <bdi dir="ltr">{formatDateTime(r.answeredAt)}</bdi>
            </p>
          ) : null}
          {r.addenda.map((a, i) => (
            <div key={i}>
              <b>{tr('ملحق')}:</b> <span style={{ whiteSpace: 'pre-wrap' }}>{a.text}</span>
              <div className="t-muted">
                <bdi>{a.by}</bdi> · <bdi dir="ltr">{formatDateTime(a.at)}</bdi>
              </div>
            </div>
          ))}
          <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {r.newAppointmentId && may('records.view') ? (
              <Link className="t-btn t-btn-ghost" href={`/clinic/visits/${r.newAppointmentId}`}>
                {tr('فتح الموعد')}
              </Link>
            ) : null}
            {r.admissionId ? (
              <Link className="t-btn t-btn-ghost" href={`/clinic/inpatient/${r.admissionId}`}>
                {tr('ملف المريض')}
              </Link>
            ) : r.appointmentId ? (
              <Link className="t-btn t-btn-ghost" href={`/clinic/visits/${r.appointmentId}`}>
                {tr('الكشف')}
              </Link>
            ) : null}
            {writes && r.can.accept ? (
              <>
                <button
                  type="button"
                  className="t-btn t-btn-primary"
                  onClick={() => setStep('accept')}
                >
                  {tr('قبول')}
                </button>
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  onClick={() => setStep('decline')}
                >
                  {tr('رفض')}
                </button>
              </>
            ) : null}
            {writes && r.can.answer ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setStep('answer')}
              >
                {tr('كتابة الرد')}
              </button>
            ) : null}
            {writes && r.can.addend ? (
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setStep('addend')}>
                {tr('إضافة ملحق')}
              </button>
            ) : null}
            {writes && r.can.cancel ? (
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setStep('cancel')}>
                {tr('إلغاء التحويل')}
              </button>
            ) : null}
          </div>
          {r.outside ? <ReferralPaper referral={r} /> : null}
        </>
      )}
    </Dialog>
  );
}

const Text = ({ label, value }: { label: string; value: string | null }) =>
  value ? (
    <p style={{ whiteSpace: 'pre-wrap' }}>
      <b>{label}:</b> <bdi>{value}</bdi>
    </p>
  ) : null;

const STEP_TITLE = {
  accept: 'قبول التحويل',
  decline: 'رفض التحويل',
  cancel: 'إلغاء التحويل',
  answer: 'كتابة الرد',
  addend: 'إضافة ملحق',
} as const;

function Act({
  r,
  step,
  onClose,
  onSaved,
}: {
  r: Referral;
  step: keyof typeof STEP_TITLE;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { may } = useClinicAccess();
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [book, setBook] = useState(false);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [outside, setOutside] = useState(false);
  const { busy, error, run } = useSend();
  const bookable = r.appointmentId !== null && may('appointments.manage');
  const [hours, minutes] = time.split(':').map(Number);
  const body = {
    accept: book
      ? {
          booking: {
            date,
            startMinute: time ? hours! * 60 + minutes! : null,
            ...(outside ? { outsideHours: true } : {}),
          },
        }
      : {},
    decline: { reason: first.trim() },
    cancel: { reason: first.trim() },
    answer: { opinion: first.trim(), recommendations: second.trim() || null },
    addend: { text: first.trim() },
  }[step];
  const ready = step === 'accept' ? !book || date !== '' : first.trim() !== '';
  const path = step === 'addend' ? 'addenda' : step;
  return (
    <Dialog
      title={tr(STEP_TITLE[step])}
      wide={step === 'answer'}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !ready}
          label={tr('تأكيد')}
          onSave={() => void run(`referrals/${r.id}/${path}`, body).then((ok) => ok && onSaved())}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {step === 'accept' ? (
        <>
          {r.kind === 'transfer' && r.admissionId ? (
            <Alert tone="warn" title={tr('بالقبول تصبح أنت طبيب المريض المنوَّم من هذه اللحظة.')} />
          ) : null}
          {bookable ? (
            <label className="t-check">
              <input type="checkbox" checked={book} onChange={(e) => setBook(e.target.checked)} />
              {tr('حجز موعد للمريض عندي')}
            </label>
          ) : null}
          {book ? (
            <>
              <div style={grid}>
                <Field
                  label={tr('اليوم')}
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
                <Field
                  label={tr('الساعة (فارغة: دون موعد)')}
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </div>
              <label className="t-check">
                <input
                  type="checkbox"
                  checked={outside}
                  onChange={(e) => setOutside(e.target.checked)}
                />
                {tr('الحجز خارج مواعيد العمل')}
              </label>
            </>
          ) : null}
        </>
      ) : step === 'answer' ? (
        <>
          <Area label={tr('الرأي')} max={4000} rows={5} value={first} onChange={setFirst} />
          <Area label={tr('التوصيات')} max={4000} value={second} onChange={setSecond} />
        </>
      ) : (
        <Area
          label={step === 'addend' ? tr('الملحق') : tr('السبب')}
          max={step === 'addend' ? 4000 : 500}
          value={first}
          onChange={setFirst}
        />
      )}
    </Dialog>
  );
}
