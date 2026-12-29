'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, useClinicAccess, useDoctors, type Bed, type PatientRow } from './data';
import { tr } from '../../lib/i18n';

/** Puts a patient who has a file into a free bed. */
export function AdmitDialog({
  bed,
  onClose,
  onSaved,
}: {
  bed: Bed;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { may } = useClinicAccess();
  const doctors = useDoctors();
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<PatientRow | null>(null);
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
  const [doctor, setDoctor] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = doctors.data?.filter((d) => d.isActive) ?? [];
  const picked = doctor || (active.length === 1 ? active[0]!.id : '');

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/admissions`, {
        method: 'POST',
        body: {
          patientId: chosen!.id,
          doctorId: picked,
          bedId: bed.id,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={`${tr('إدخال مريض')} · ${bed.ward} · ${bed.name}`}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !chosen || !picked}
          label={tr('إدخال')}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {chosen ? (
        <p className="t-row">
          <b>{chosen.name}</b>
          <button type="button" className="t-linkbtn" onClick={() => setChosen(null)}>
            {tr('غيّر المريض')}
          </button>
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
                onClick={() => setChosen(p)}
              >
                {p.name} · {p.fileNo}
              </button>
            ))}
          </div>
        </>
      )}
      {!doctors.data ? (
        <Pending error={doctors.error} retry={doctors.reload} />
      ) : (
        <SelectField
          label={tr('الطبيب')}
          value={picked}
          onChange={(e) => setDoctor(e.target.value)}
        >
          <option value="">{tr('اختر الطبيب')}</option>
          {active.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </SelectField>
      )}
      {may('records.write') ? (
        <Field
          label={tr('سبب الإدخال (اختياري)')}
          hint={tr('معلومة طبية، لا يراها الاستقبال')}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      ) : null}
    </Dialog>
  );
}
