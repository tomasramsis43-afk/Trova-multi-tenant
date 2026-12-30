'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, useClinicAccess, useDoctors, type PatientRow } from './data';
import { DAY_PART, type AppointmentRequest } from './front-data';
import { useSlotTime } from './slot-picker';

const PatientDialog = dynamic(() => import('./patient-dialog').then((m) => m.PatientDialog), {
  ssr: false,
});

/** Books what was asked for: the desk picks the patient, the doctor and the time. */
export function ConfirmRequestDialog({
  request,
  onClose,
  onSaved,
}: {
  request: AppointmentRequest;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { may } = useClinicAccess();
  const doctors = useDoctors();
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const found = useLoad(
    async () =>
      patient || q.trim().length < 2 || !may('patients.view')
        ? []
        : (
            await api<{ rows: PatientRow[] }>(
              `${CLN}/patients?limit=8&q=${encodeURIComponent(q.trim())}`,
            )
          ).rows,
    `${patient?.id ?? ''}:${q.trim()}`,
    CLINIC_ERRORS,
  );
  const [doctor, setDoctor] = useState(request.doctor?.id ?? '');
  const [day, setDay] = useState(request.date < today() ? today() : request.date);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = doctors.data?.filter((d) => d.isActive) ?? [];
  // The asked department's doctors come first.
  const ordered = [...active].sort(
    (a, b) =>
      Number(b.department.id === request.department?.id) -
      Number(a.department.id === request.department?.id),
  );
  const picked = active.some((d) => d.id === doctor) ? doctor : '';
  const time = useSlotTime(picked, day);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/appointment-requests/${request.id}/confirm`, {
        method: 'POST',
        body: {
          patientId: patient!.id,
          doctorId: picked,
          date: day,
          startMinute: time.minute,
          ...(time.outsideHours ? { outsideHours: true } : {}),
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      time.refused(err);
      setBusy(false);
    }
  }

  if (adding) {
    return (
      <PatientDialog
        name={request.name}
        phone={request.phone}
        onClose={() => setAdding(false)}
        onSaved={(id, name) => {
          setPatient({ id, name });
          setAdding(false);
        }}
      />
    );
  }

  const offered = q.trim().length >= 2 ? (found.data ?? []) : request.matches;
  return (
    <Dialog
      wide
      title={tr('تأكيد الموعد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !patient || !picked || !day || !time.ready}
          label={tr('احجز')}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>
        <b>{request.name}</b> · <bdi dir="ltr">{request.phone}</bdi>
      </p>
      <p className="t-muted">
        {tr('المطلوب: {date}، {part}', {
          date: formatDate(request.date),
          part: tr(DAY_PART[request.part]),
        })}
        {request.department ? ` · ${request.department.name}` : ''}
      </p>
      {patient ? (
        <p className="t-row">
          <b>{patient.name}</b>
          <button type="button" className="t-linkbtn" onClick={() => setPatient(null)}>
            {tr('غيّر المريض')}
          </button>
        </p>
      ) : (
        <>
          {request.matches.length ? (
            <p className="t-muted">{tr('ملفات بنفس رقم الجوال، اختر الصحيح منها:')}</p>
          ) : null}
          <Field
            label={tr('المريض')}
            placeholder={tr('الاسم أو الجوال أو رقم الملف')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {found.error ? <Alert tone="bad" title={found.error} /> : null}
          <div className="t-row" style={{ flexWrap: 'wrap' }}>
            {offered.map((p) => (
              <button
                key={p.id}
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setPatient({ id: p.id, name: p.name })}
              >
                {p.name} · {p.fileNo}
              </button>
            ))}
            {may('patients.manage') ? (
              <button type="button" className="t-linkbtn" onClick={() => setAdding(true)}>
                {tr('مريض جديد')}
              </button>
            ) : null}
          </div>
        </>
      )}
      {!doctors.data ? (
        <Pending error={doctors.error} retry={doctors.reload} />
      ) : (
        <div style={grid}>
          <SelectField
            label={tr('الطبيب')}
            value={picked}
            onChange={(e) => setDoctor(e.target.value)}
          >
            <option value="">{tr('اختر الطبيب')}</option>
            {ordered.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} · {d.department.name}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('اليوم')}
            type="date"
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
        </div>
      )}
      {picked ? time.view(setDay) : null}
    </Dialog>
  );
}

export function DeclineRequestDialog({
  request,
  onClose,
  onSaved,
}: {
  request: AppointmentRequest;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/appointment-requests/${request.id}/decline`, {
        method: 'POST',
        body: { reason: reason.trim() },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('رفض الطلب')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !reason.trim()}
          label={tr('رفض الطلب')}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('سبب الرفض')}
        hint={tr('يبقى داخل المنشأة ولا يُرسل إلى صاحب الطلب.')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
