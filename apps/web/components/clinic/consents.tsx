'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate, formatDateTime } from '../../lib/format';
import { isEn, tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Attachments } from '../attachments/attachments';
import { DialogButtons, grid, Pending, StatusBadge, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  CONSENT_STATUS,
  type Consent,
  type ConsentSetup,
  type ConsentSource,
} from './consent-data';
import { ConsentPaper } from './consent-paper';
import { CLN, useClinicAccess, useDoctors } from './data';
import { useSend } from './stay-common';

/** Between items of a list on screen. */
const sep = () => (isEn() ? ', ' : '، '); // i18n-ignore: punctuation

/**
 * The consents of a patient, visit, stay or operation, and a new one. Nothing from a server
 * without them.
 */
export function ConsentPanel({
  source,
  procedureName,
  onOpen,
  onChanged,
}: {
  source: ConsentSource;
  /** Of the operation, filled in for the doctor. */
  procedureName?: string;
  /** A consent with its own paper is open: the page puts its paper away. */
  onOpen?: (open: boolean) => void;
  onChanged?: () => void;
}) {
  const { may, writable } = useClinicAccess();
  const query = new URLSearchParams(source as Record<string, string>).toString();
  const rows = useLoad(() => api<Consent[]>(`${CLN}/consents?${query}`), query, CLINIC_ERRORS);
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
  const open = rows.data.find((r) => r.id === shown);
  const canAdd =
    writable && may('records.write') && may('records.view') && !('patientId' in source);
  return (
    <section className="t-panel" aria-label={tr('إقرارات الموافقة')}>
      <div className="t-panel-h">
        <h2>{tr('إقرارات الموافقة')}</h2>
        {canAdd ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            onClick={() => setAdding(true)}
          >
            {tr('إقرار جديد')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b">
        {rows.data.length ? (
          <ul>
            {rows.data.map((c) => (
              <li key={c.id} className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <b>{isEn() ? c.form.titleEn : c.form.titleAr}</b>
                <StatusBadge status={c.status} of={CONSENT_STATUS} />
                <ConsentMarks consent={c} />
                <button type="button" className="t-btn t-btn-ghost" onClick={() => show(c.id)}>
                  {tr('فتح')}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="t-muted">{tr('لا توجد إقرارات')}</p>
        )}
      </div>
      {adding ? (
        <PrepareDialog
          source={source}
          procedureName={procedureName}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            changed();
          }}
        />
      ) : null}
      {open ? (
        <ConsentDialog
          consent={open}
          onClose={() => {
            show(null);
            // The scan may have been added meanwhile.
            changed();
          }}
          onChanged={changed}
        />
      ) : null}
    </section>
  );
}

function ConsentMarks({ consent: c }: { consent: Consent }) {
  const paper = c.status === 'signed' || c.status === 'refused' || c.status === 'withdrawn';
  return (
    <>
      {c.expired ? <span className="t-badge is-bad">{tr('انتهت صلاحيته')}</span> : null}
      {paper && !c.scanned ? (
        <span className="t-badge is-warn">{tr('دون نسخة ممسوحة')}</span>
      ) : null}
      <span className="t-muted">
        {c.doctor ?? ''}
        {c.validUntil && c.status === 'signed' ? (
          <>
            {' · '}
            {tr('صالح حتى')} <bdi dir="ltr">{formatDate(c.validUntil)}</bdi>
          </>
        ) : null}
      </span>
    </>
  );
}

const DETAILS = [
  ['expected', 'النتيجة المتوقعة', 2000],
  ['risks', 'المخاطر والمضاعفات المحتملة', 4000],
  ['alternatives', 'البدائل المتاحة', 2000],
  ['refusal', 'عواقب الرفض', 2000],
  ['notes', 'ملاحظات', 2000],
] as const;

function PrepareDialog({
  source,
  procedureName,
  onClose,
  onSaved,
}: {
  source: ConsentSource;
  procedureName?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const setup = useLoad(() => api<ConsentSetup>(`${CLN}/consent-templates`), '', CLINIC_ERRORS);
  const doctors = useDoctors();
  const [templateId, setTemplateId] = useState('');
  const [providerId, setProviderId] = useState('');
  const [language, setLanguage] = useState<'ar' | 'en'>('ar');
  const [name, setName] = useState(procedureName ?? '');
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [interpreter, setInterpreter] = useState('');
  const { busy, error, run } = useSend();
  const active = setup.data?.rows?.filter((t) => t.isActive) ?? [];
  const save = () =>
    void run('consents', {
      ...source,
      templateId,
      language,
      ...(providerId ? { providerId } : {}),
      procedureName: name.trim() || null,
      ...Object.fromEntries(DETAILS.map(([k]) => [k, texts[k]?.trim() || null])),
      interpreter: interpreter.trim() || null,
    }).then((ok) => ok && onSaved());
  return (
    <Dialog
      title={tr('إقرار جديد')}
      wide
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !templateId}
          label={tr('إعداد الإقرار')}
          onSave={save}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!setup.data ? (
        <Pending error={setup.error} retry={setup.reload} />
      ) : !active.length ? (
        <Alert
          tone="info"
          title={tr('لا توجد نماذج إقرار. تُضاف من شاشة إعداد العيادات (الأطباء).')}
        />
      ) : (
        <>
          <SelectField
            label={tr('النموذج')}
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            <option value="">{tr('اختر')}</option>
            {active.map((t) => (
              <option key={t.id} value={t.id}>
                {isEn() ? t.titleEn : t.titleAr}
              </option>
            ))}
          </SelectField>
          <div style={grid}>
            <SelectField
              label={tr('الطبيب')}
              value={providerId}
              onChange={(e) => setProviderId(e.target.value)}
            >
              <option value="">{tr('طبيب الحالة')}</option>
              {(Array.isArray(doctors.data) ? doctors.data : [])
                .filter((d) => d.isActive)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </SelectField>
            <SelectField
              label={tr('لغة الشرح')}
              value={language}
              onChange={(e) => setLanguage(e.target.value as 'ar' | 'en')}
            >
              <option value="ar">{tr('العربية')}</option>
              <option value="en">{tr('الإنجليزية')}</option>
            </SelectField>
          </div>
          <Field
            label={tr('اسم الإجراء')}
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {DETAILS.map(([k, label, max]) => (
            <div key={k} className="t-field">
              <label className="t-label" htmlFor={`consent-${k}`}>
                {tr(label)}
              </label>
              <textarea
                id={`consent-${k}`}
                className="t-input"
                rows={2}
                maxLength={max}
                value={texts[k] ?? ''}
                onChange={(e) => setTexts({ ...texts, [k]: e.target.value })}
              />
            </div>
          ))}
          <Field
            label={tr('اسم المترجم (إن وُجد)')}
            maxLength={160}
            value={interpreter}
            onChange={(e) => setInterpreter(e.target.value)}
          />
        </>
      )}
    </Dialog>
  );
}

function ConsentDialog({
  consent: c,
  onClose,
  onChanged,
}: {
  consent: Consent;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { may, writable } = useClinicAccess();
  const [step, setStep] = useState<'sign' | 'refuse' | 'withdraw' | 'cancel' | null>(null);
  const viewer = writable && may('records.view');
  const writes = viewer && may('records.write');
  const records = viewer && (may('records.write') || may('nursing.write'));
  const done = () => {
    setStep(null);
    onChanged();
  };
  const back = () => setStep(null);
  if (step === 'sign' || step === 'refuse') {
    return <SignDialog consent={c} refusal={step === 'refuse'} onClose={back} onSaved={done} />;
  }
  if (step === 'withdraw' || step === 'cancel') {
    return <EndDialog consent={c} withdraw={step === 'withdraw'} onClose={back} onSaved={done} />;
  }
  const s = c.signature;
  return (
    <Dialog
      title={isEn() ? c.form.titleEn : c.form.titleAr}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            {tr('طباعة الإقرار')}
          </button>
        </>
      }
    >
      <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <StatusBadge status={c.status} of={CONSENT_STATUS} />
        <ConsentMarks consent={c} />
      </div>
      <div style={{ whiteSpace: 'pre-wrap' }} dir="auto">
        {isEn() && c.form.bodyEn ? c.form.bodyEn : c.form.bodyAr}
      </div>
      {c.details.procedureName ? (
        <p>
          <b>{tr('اسم الإجراء')}:</b> <bdi>{c.details.procedureName}</bdi>
        </p>
      ) : null}
      {DETAILS.map(([k, label]) =>
        c.details[k] ? (
          <p key={k} style={{ whiteSpace: 'pre-wrap' }}>
            <b>{tr(label)}:</b> <bdi>{c.details[k]}</bdi>
          </p>
        ) : null,
      )}
      {s ? (
        <div>
          {c.signedAt ? (
            <p>
              {tr('وقت التوقيع')}: <bdi dir="ltr">{formatDateTime(c.signedAt)}</bdi>
            </p>
          ) : null}
          {s.patient ? <p>{tr('وقّع المريض')}</p> : null}
          {s.guardian ? (
            <p>
              {tr('ولي الأمر أو الممثل')}: <bdi>{s.guardian.name}</bdi> (
              <bdi>{s.guardian.relationship}</bdi>)
              {s.guardian.idNumber ? <bdi dir="ltr"> {s.guardian.idNumber}</bdi> : null}
            </p>
          ) : null}
          {s.reason ? (
            <p>
              {tr('سبب توقيع الممثل')}: <bdi>{s.reason}</bdi>
            </p>
          ) : null}
          <p>
            {tr('الشاهدان')}: <bdi>{s.witnesses.join(sep())}</bdi>
          </p>
          <p>
            {s.copyRequested ? tr('طلب المريض نسخة') : tr('لم يطلب المريض نسخة')}
            {' · '}
            {s.copyGiven ? tr('سُلّمت النسخة') : tr('لم تُسلَّم نسخة')}
          </p>
        </div>
      ) : null}
      {c.withdrawn ? (
        <Alert
          tone="bad"
          title={tr('سحب الإقرار {who}: {reason}', {
            who: c.withdrawn.who,
            reason: c.withdrawn.reason,
          })}
        />
      ) : null}
      {c.cancelReason ? (
        <p>
          {tr('سبب الإلغاء')}: <bdi>{c.cancelReason}</bdi>
        </p>
      ) : null}
      <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        {c.status === 'prepared' && records ? (
          <>
            <button type="button" className="t-btn t-btn-primary" onClick={() => setStep('sign')}>
              {tr('تسجيل التوقيع')}
            </button>
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setStep('refuse')}>
              {tr('تسجيل الرفض')}
            </button>
          </>
        ) : null}
        {c.status === 'prepared' && writes ? (
          <button type="button" className="t-btn t-btn-ghost" onClick={() => setStep('cancel')}>
            {tr('إلغاء الإقرار')}
          </button>
        ) : null}
        {c.status === 'signed' && records ? (
          <button type="button" className="t-btn t-btn-ghost" onClick={() => setStep('withdraw')}>
            {tr('سحب الإقرار')}
          </button>
        ) : null}
      </div>
      {c.status === 'signed' || c.status === 'refused' || c.status === 'withdrawn' ? (
        <Attachments kind="clinic-consents" id={c.id} canWrite={records} canDelete={false} />
      ) : null}
      <ConsentPaper consent={c} />
    </Dialog>
  );
}

/** «الآن» in the browser's own clock, for a datetime-local field. */
const local = (d: Date) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

const SIGNERS_NOTE: Record<Consent['signers'], string> = {
  guardian: 'المريض دون 15 سنة: يوقّع ولي الأمر.',
  both: 'المريض بين 15 و18 سنة: يوقّع المريض وولي الأمر معًا.',
  patient: 'المريض بالغ: يوقّع بنفسه، أو ممثله النظامي مع ذكر السبب.',
  unknown: 'العمر غير معروف: تحقّق من أهلية من يوقّع.',
};

function SignDialog({
  consent: c,
  refusal,
  onClose,
  onSaved,
}: {
  consent: Consent;
  refusal: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [by, setBy] = useState<'patient' | 'guardian'>(
    c.signers === 'guardian' ? 'guardian' : 'patient',
  );
  const [guardian, setGuardian] = useState({ name: '', relationship: '', idNumber: '' });
  const [reason, setReason] = useState('');
  const [witnesses, setWitnesses] = useState<[string, string]>(['', '']);
  const [at, setAt] = useState(() => local(new Date()));
  const [requested, setRequested] = useState(false);
  const [given, setGiven] = useState(false);
  const { busy, error, run } = useSend();
  // At 15 to 18 both sign; a refusal is taken from either of them.
  const both = c.signers === 'both' && !refusal;
  const patient = c.signers !== 'guardian' && (both || by === 'patient');
  const represented = c.signers === 'guardian' || both || by === 'guardian';
  const needsReason = c.signers === 'patient' && by === 'guardian';
  const ready =
    at !== '' &&
    witnesses.every((w) => w.trim()) &&
    (!represented || (guardian.name.trim() && guardian.relationship.trim())) &&
    (!needsReason || reason.trim());
  const save = () =>
    void run(`consents/${c.id}/signature`, {
      outcome: refusal ? 'refused' : 'signed',
      signedAt: new Date(at).toISOString(),
      patient,
      guardian: represented
        ? {
            name: guardian.name.trim(),
            relationship: guardian.relationship.trim(),
            idNumber: guardian.idNumber.trim() || null,
          }
        : null,
      reason: needsReason ? reason.trim() : null,
      witnesses: witnesses.map((w) => w.trim()),
      copyRequested: requested,
      copyGiven: given,
    }).then((ok) => ok && onSaved());
  return (
    <Dialog
      title={refusal ? tr('تسجيل الرفض') : tr('تسجيل التوقيع')}
      wide
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !ready}
          label={tr('تسجيل')}
          onSave={save}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Alert tone={c.signers === 'unknown' ? 'warn' : 'info'} title={tr(SIGNERS_NOTE[c.signers])} />
      {!both && c.signers !== 'guardian' ? (
        <SelectField
          label={tr('الموقّع')}
          value={by}
          onChange={(e) => setBy(e.target.value as 'patient' | 'guardian')}
        >
          <option value="patient">{tr('المريض نفسه')}</option>
          <option value="guardian">{tr('ولي الأمر أو الممثل')}</option>
        </SelectField>
      ) : null}
      {represented ? (
        <div style={grid}>
          <Field
            label={tr('اسم ولي الأمر أو الممثل')}
            maxLength={160}
            value={guardian.name}
            onChange={(e) => setGuardian({ ...guardian, name: e.target.value })}
          />
          <Field
            label={tr('صلة القرابة')}
            maxLength={80}
            value={guardian.relationship}
            onChange={(e) => setGuardian({ ...guardian, relationship: e.target.value })}
          />
          <Field
            label={tr('رقم الهوية (اختياري)')}
            maxLength={40}
            dir="ltr"
            value={guardian.idNumber}
            onChange={(e) => setGuardian({ ...guardian, idNumber: e.target.value })}
          />
        </div>
      ) : null}
      {needsReason ? (
        <Field
          label={tr('سبب توقيع الممثل (عدم أهلية المريض)')}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      ) : null}
      <div style={grid}>
        {[tr('الشاهد الأول'), tr('الشاهد الثاني')].map((label, i) => (
          <Field
            key={i}
            label={label}
            maxLength={160}
            value={witnesses[i]}
            onChange={(e) =>
              setWitnesses(
                i === 0 ? [e.target.value, witnesses[1]] : [witnesses[0], e.target.value],
              )
            }
          />
        ))}
        <Field
          label={tr('وقت التوقيع')}
          type="datetime-local"
          value={at}
          onChange={(e) => setAt(e.target.value)}
        />
      </div>
      <label className="t-check">
        <input
          type="checkbox"
          checked={requested}
          onChange={(e) => setRequested(e.target.checked)}
        />
        {tr('طلب المريض نسخة')}
      </label>
      <label className="t-check">
        <input type="checkbox" checked={given} onChange={(e) => setGiven(e.target.checked)} />
        {tr('سُلّمت النسخة')}
      </label>
    </Dialog>
  );
}

function EndDialog({
  consent: c,
  withdraw,
  onClose,
  onSaved,
}: {
  consent: Consent;
  withdraw: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [who, setWho] = useState('');
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSend();
  return (
    <Dialog
      title={withdraw ? tr('سحب الإقرار') : tr('إلغاء الإقرار')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !reason.trim() || (withdraw && !who.trim())}
          label={tr('تأكيد')}
          onSave={() =>
            void run(`consents/${c.id}/${withdraw ? 'withdraw' : 'cancel'}`, {
              ...(withdraw ? { who: who.trim() } : {}),
              reason: reason.trim(),
            }).then((ok) => ok && onSaved())
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {withdraw ? (
        <Field
          label={tr('من سحب الموافقة')}
          maxLength={160}
          value={who}
          onChange={(e) => setWho(e.target.value)}
        />
      ) : null}
      <Field
        label={withdraw ? tr('سبب السحب') : tr('سبب الإلغاء')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
