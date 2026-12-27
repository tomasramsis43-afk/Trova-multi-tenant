'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, minutesOf, useClinicAccess, useDoctors, type PatientRow } from './data';
import { tr } from '../../lib/i18n';

const PatientDialog = dynamic(() => import('./patient-dialog').then((m) => m.PatientDialog), {
  ssr: false,
});

/** Books a time with a doctor, or puts someone who is here in the queue. */
export function BookDialog({
  date,
  doctorId,
  patient,
  onClose,
  onSaved,
}: {
  date?: string;
  doctorId?: string;
  patient?: { id: string; name: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const { may } = useClinicAccess();
  const doctors = useDoctors();
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState(patient ?? null);
  const [adding, setAdding] = useState(false);
  const found = useLoad(
    async () =>
      chosen || q.trim().length < 2
        ? []
        : (
            await api<{ rows: PatientRow[] }>(
              `${CLN}/patients?limit=8&q=${encodeURIComponent(q.trim())}`,
            )
          ).rows,
    `${chosen?.id ?? ''}:${q.trim()}`,
    CLINIC_ERRORS,
  );
  const [doctor, setDoctor] = useState(doctorId ?? '');
  const [day, setDay] = useState(date ?? today());
  const [time, setTime] = useState('');
  const [walkIn, setWalkIn] = useState(false);
  const [followUp, setFollowUp] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = doctors.data?.filter((d) => d.isActive) ?? [];
  const only = active.length === 1 ? active[0]!.id : '';
  const picked = doctor || only;
  const minute = minutesOf(time);
  const valid = Boolean(chosen && picked && day && (walkIn || minute !== null));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/appointments`, {
        method: 'POST',
        body: {
          patientId: chosen!.id,
          doctorId: picked,
          date: walkIn ? today() : day,
          ...(walkIn ? {} : { startMinute: minute }),
          ...(followUp ? { followUp: true } : {}),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  if (adding) {
    return (
      <PatientDialog
        name={q.trim()}
        onClose={() => setAdding(false)}
        onSaved={(id, name) => {
          setChosen({ id, name });
          setAdding(false);
        }}
      />
    );
  }

  return (
    <Dialog
      wide
      title={tr('حجز موعد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          label={tr('احجز')}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!doctors.data ? (
        <Pending error={doctors.error} retry={doctors.reload} />
      ) : !active.length ? (
        <Alert tone="info" title={tr('أضف طبيبًا أولًا من صفحة الأطباء.')} />
      ) : (
        <>
          {chosen ? (
            <p className="t-row">
              <b>{chosen.name}</b>
              {patient ? null : (
                <button type="button" className="t-linkbtn" onClick={() => setChosen(null)}>
                  {tr('غيّر المريض')}
                </button>
              )}
            </p>
          ) : (
            <>
              <Field
                label={tr('المريض')}
                placeholder={tr('الاسم أو الجوال أو رقم الملف')}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              {found.error ? <Alert tone="bad" title={found.error} /> : null}
              <div className="t-row" style={{ flexWrap: 'wrap' }}>
                {found.data?.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="t-btn t-btn-secondary"
                    onClick={() => setChosen({ id: p.id, name: p.name })}
                  >
                    {p.name} · {p.fileNo}
                  </button>
                ))}
                {may('patients.manage') && q.trim().length >= 2 ? (
                  <button type="button" className="t-linkbtn" onClick={() => setAdding(true)}>
                    {tr('مريض جديد')}
                  </button>
                ) : null}
              </div>
            </>
          )}
          <div style={grid}>
            <SelectField
              label={tr('الطبيب')}
              value={picked}
              onChange={(e) => setDoctor(e.target.value)}
            >
              <option value="">{tr('اختر الطبيب')}</option>
              {active.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.department.name}
                </option>
              ))}
            </SelectField>
            {walkIn ? null : (
              <Field
                label={tr('اليوم')}
                type="date"
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
            )}
            {walkIn ? null : (
              <Field
                label={tr('الساعة')}
                placeholder="10:30"
                dir="ltr"
                value={time}
                error={time && minute === null ? tr('اكتبها هكذا: 14:30') : null}
                onChange={(e) => setTime(latin(e.target.value))}
              />
            )}
            <Field
              label={tr('سبب الزيارة (اختياري)')}
              hint={tr('معلومة غير طبية، يراها الاستقبال')}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <label className="t-check">
            <input type="checkbox" checked={walkIn} onChange={(e) => setWalkIn(e.target.checked)} />
            {tr('حضر الآن من غير موعد')}
          </label>
          <label className="t-check">
            <input
              type="checkbox"
              checked={followUp}
              onChange={(e) => setFollowUp(e.target.checked)}
            />
            {tr('متابعة لزيارة سابقة')}
          </label>
        </>
      )}
    </Dialog>
  );
}
