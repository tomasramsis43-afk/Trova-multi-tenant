'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { tr } from '../../lib/i18n';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { CLN, type Appointment } from './data';
import { useSlotTime } from './slot-picker';

/** Moves a booked appointment to another day or time with the same doctor. */
export function RescheduleDialog({
  appointment,
  date,
  onClose,
  onSaved,
}: {
  appointment: Appointment;
  date: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [day, setDay] = useState(date);
  const time = useSlotTime(appointment.doctor.id, day, appointment.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/appointments/${appointment.id}/reschedule`, {
        method: 'POST',
        body: {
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

  return (
    <Dialog
      wide
      title={tr('تغيير الموعد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !day || !time.ready}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>
        <b>{appointment.patient.name}</b>
        <span className="t-muted"> {appointment.doctor.name}</span>
      </p>
      <Field label={tr('اليوم')} type="date" value={day} onChange={(e) => setDay(e.target.value)} />
      {time.view(setDay)}
    </Dialog>
  );
}
