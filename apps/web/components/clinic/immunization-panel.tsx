'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText, Pending, StatusBadge, useLoad } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { Area, AskDialog } from './ask-dialog';
import { CLN, useClinicAccess } from './data';
import {
  ACKS,
  type Acks,
  DOSE_STATE,
  type ImmunizationFile,
  type ImmunizationRecord,
  type Vaccine,
} from './immunization-data';
import { VaccinationCard } from './vaccination-card';

const DoseRecordDialog = dynamic(
  () => import('./dose-record-dialog').then((m) => m.DoseRecordDialog),
  { ssr: false },
);

/** An older server answers 404: nothing to show, rather than a failure. */
const offered = <T,>(path: string) =>
  api<T>(path).catch((err: unknown) => {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  });

/** The immunization record of one patient. Absent while the server does not offer it. */
export function ImmunizationPanel({ patientId }: { patientId: string }) {
  const { may, writable } = useClinicAccess();
  const file = useLoad(
    () => offered<ImmunizationFile>(`${CLN}/patients/${patientId}/immunizations`),
    patientId,
    CLINIC_ERRORS,
  );
  const vaccines = useLoad(() => offered<Vaccine[]>(`${CLN}/vaccines`), '', CLINIC_ERRORS);
  const [giving, setGiving] = useState<{ vaccineId: string; doseNo: number } | 'new' | null>(null);
  const [fixing, setFixing] = useState<ImmunizationRecord | null>(null);
  const [voiding, setVoiding] = useState<ImmunizationRecord | null>(null);
  const [printing, setPrinting] = useState(false);
  const data = file.data;
  const failed = file.error ?? vaccines.error;
  const retry = () => {
    file.reload();
    vaccines.reload();
  };
  if (!data?.records || !Array.isArray(vaccines.data)) {
    return failed ? (
      <section className="t-panel" aria-labelledby="h-vaccines">
        <div className="t-panel-h">
          <h2 id="h-vaccines">{tr('التطعيمات')}</h2>
        </div>
        <div className="t-panel-b">
          <Pending error={failed} retry={retry} />
        </div>
      </section>
    ) : null;
  }
  const write = writable && (may('records.write') || may('nursing.write'));
  const owed = data.schedule.filter((s) => s.state && s.state !== 'given' && s.state !== 'later');
  const done = () => {
    setGiving(null);
    setFixing(null);
    setVoiding(null);
    file.reload();
  };
  return (
    <section className="t-panel" aria-labelledby="h-vaccines">
      <div className="t-panel-h">
        <h2 id="h-vaccines">{tr('التطعيمات')}</h2>
        <div className="t-row t-push">
          {write && vaccines.data.some((v) => v.isActive) ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setGiving('new')}
            >
              {tr('تسجيل جرعة')}
            </button>
          ) : null}
          {data.records.length ? (
            <button
              type="button"
              className="t-btn t-btn-ghost"
              onClick={() => {
                // The page holds other papers: the card is mounted only while it is printed.
                window.addEventListener('afterprint', () => setPrinting(false), { once: true });
                setPrinting(true);
                setTimeout(() => window.print(), 100);
              }}
            >
              {tr('طباعة بطاقة التطعيمات')}
            </button>
          ) : null}
        </div>
      </div>
      {failed ? (
        <div className="t-panel-b">
          <Pending error={failed} retry={retry} />
        </div>
      ) : null}
      {!data.patient.birthDate ? (
        <p className="t-panel-b t-muted">{tr('أضف تاريخ الميلاد لتظهر الجرعات المستحقة.')}</p>
      ) : null}
      <ul className="t-rows">
        {owed.map((s) => (
          <li key={`${s.vaccineId}-${s.doseNo}`}>
            <span className="t-grow">
              <b>
                {s.vaccine} · {tr('الجرعة {n}', { n: s.doseNo })}
              </b>
              <small>
                <bdi dir="ltr">{formatDate(s.dueDate!)}</bdi>
              </small>
            </span>
            <StatusBadge status={s.state!} of={DOSE_STATE} />
            {write ? (
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setGiving(s)}>
                {tr('تسجيل')}
              </button>
            ) : null}
          </li>
        ))}
        {data.records.map((r) => (
          <li key={r.id} style={{ flexWrap: 'wrap' }}>
            <span className="t-grow">
              <b style={r.voided ? { textDecoration: 'line-through' } : undefined}>
                {r.vaccine} · {tr('الجرعة {n}', { n: r.doseNo })}
              </b>
              <small>
                <bdi dir="ltr">{formatDate(r.givenOn)}</bdi> · {r.givenBy}
                {r.lotNo ? ` · ${tr('تشغيلة {lot}', { lot: r.lotNo })}` : ''}
                {r.site ? ` · ${r.site}` : ''}
                {r.here ? '' : ` · ${r.outsidePlace ?? tr('في مكان آخر')}`}
                {r.note ? ` · ${r.note}` : ''}
                {r.earlyAck ? ` · ${tr('أُعطيت قبل موعدها أو دون الفاصل الأدنى')}` : ''}
                {r.expiredAck ? ` · ${tr('تشغيلة منتهية الصلاحية')}` : ''}
                {r.history.map(
                  (h) =>
                    ` · ${tr('صححها {name}: {reason}', { name: h.by ?? '', reason: h.reason })}`,
                )}
                {r.voided ? ` · ${tr('أُبطلت: {reason}', { reason: r.voided.reason ?? '' })}` : ''}
              </small>
            </span>
            {write && !r.voided ? (
              <>
                <button type="button" className="t-btn t-btn-ghost" onClick={() => setFixing(r)}>
                  {tr('تصحيح')}
                </button>
                <button type="button" className="t-btn t-btn-ghost" onClick={() => setVoiding(r)}>
                  {tr('إبطال')}
                </button>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {giving ? (
        <DoseRecordDialog
          patientId={patientId}
          file={data}
          vaccines={vaccines.data}
          start={giving === 'new' ? undefined : giving}
          onClose={() => setGiving(null)}
          onSaved={done}
        />
      ) : null}
      {fixing ? (
        <CorrectDialog record={fixing} onClose={() => setFixing(null)} onSaved={done} />
      ) : null}
      {voiding ? (
        <AskDialog
          title={tr('إبطال سجل أُدخل خطأً')}
          path={`${CLN}/immunizations/${voiding.id}/void`}
          asks={[
            {
              key: 'reason',
              label: voiding.billed
                ? tr('السبب (ألغِ أيضًا الخدمة المضافة إلى الزيارة)')
                : voiding.fromStock
                  ? tr('السبب (تعود الجرعة إلى المخزون)')
                  : tr('السبب'),
              type: 'long',
            },
          ]}
          onClose={() => setVoiding(null)}
          onDone={done}
        />
      ) : null}
      {printing ? <VaccinationCard file={data} /> : null}
    </section>
  );
}

function CorrectDialog({
  record: r,
  onClose,
  onSaved,
}: {
  record: ImmunizationRecord;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [v, setV] = useState({
    givenOn: r.givenOn,
    lotNo: r.lotNo ?? '',
    expiry: r.expiry ?? '',
    site: r.site ?? '',
    givenBy: r.givenBy,
    note: r.note ?? '',
  });
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [acks, setAcks] = useState<Acks>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const set = (key: keyof typeof v) => (e: { target: { value: string } }) => {
    if (key === 'givenOn' || key === 'lotNo' || key === 'expiry') {
      setAcks({});
      setConfirm(null);
    }
    setV((old) => ({ ...old, [key]: e.target.value }));
  };

  async function save(more: Acks = acks) {
    setBusy(true);
    setError(null);
    const { givenOn, givenBy, lotNo, expiry, site, note } = v;
    try {
      await api(`${CLN}/immunizations/${r.id}`, {
        method: 'PATCH',
        body: {
          reason: reason.trim(),
          givenOn,
          givenBy: givenBy.trim(),
          site: site.trim() || null,
          note: note.trim() || null,
          ...(r.fromStock ? {} : { lotNo: lotNo.trim() || null, expiry: expiry || null }),
          ...more,
        },
      });
      onSaved();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;
      if (code && ACKS[code]) setConfirm(code);
      else setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('تصحيح سجل التطعيم')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !reason.trim() || !v.givenOn || !v.givenBy.trim()}
            onClick={() => void save()}
          >
            {tr('حفظ')}
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {confirm ? (
        <Alert tone="warn" title={tr(CLINIC_ERRORS[confirm]!)}>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => {
              const next = { ...acks, [ACKS[confirm]!]: true };
              setAcks(next);
              setConfirm(null);
              void save(next);
            }}
          >
            {tr('أؤكد وأحفظ التصحيح')}
          </button>
        </Alert>
      ) : null}
      <Field label={tr('تاريخ الإعطاء')} type="date" value={v.givenOn} onChange={set('givenOn')} />
      <Field
        label={tr('من أعطى الجرعة')}
        maxLength={200}
        value={v.givenBy}
        onChange={set('givenBy')}
      />
      {r.fromStock ? null : (
        <>
          <Field
            label={tr('رقم التشغيلة')}
            maxLength={100}
            value={v.lotNo}
            onChange={set('lotNo')}
          />
          <Field
            label={tr('تاريخ انتهاء الصلاحية')}
            type="date"
            value={v.expiry}
            onChange={set('expiry')}
          />
        </>
      )}
      <Field label={tr('موضع الحقن')} maxLength={100} value={v.site} onChange={set('site')} />
      <Field label={tr('ملاحظة')} maxLength={1000} value={v.note} onChange={set('note')} />
      <Area label={tr('سبب التصحيح')} max={500} value={reason} onChange={setReason} />
    </Dialog>
  );
}
