'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DOSE_STATUS, MED_ROUTE } from '../../lib/labels';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { toIso } from '../maintenance/format';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, type DoseStatus, type MedRoute } from './data';

export interface DoseTarget {
  orderId: string;
  drug: string;
  dose: string;
  route: MedRoute;
  allergies: string | null;
  /** Absent for a dose given when needed. */
  dueAt?: string;
  /** Who the patient is, when the list mixes several. */
  patient?: string;
}

/** Records what happened to one dose. */
export function DoseDialog({
  target,
  onClose,
  onSaved,
}: {
  target: DoseTarget;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [status, setStatus] = useState<DoseStatus>('given');
  const [at, setAt] = useState('');
  const [dose, setDose] = useState('');
  const [note, setNote] = useState('');
  const [limit, setLimit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const due = target.dueAt ? Date.parse(target.dueAt) : null;
  const choices = (Object.keys(DOSE_STATUS) as DoseStatus[]).filter(
    (s) => s !== 'missed' || (due !== null && due <= Date.now()),
  );
  const when = at ? Date.parse(at) : Date.now();
  const early = due !== null && when < due - 3_600_000;
  const needsNote = status !== 'given' || early || limit;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/med-orders/${target.orderId}/doses`, {
        method: 'POST',
        body: {
          status,
          ...(target.dueAt ? { dueAt: target.dueAt } : {}),
          ...(at ? { at: toIso(at) } : {}),
          ...(dose.trim() ? { dose: dose.trim() } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(limit ? { override: true } : {}),
        },
      });
      onSaved();
    } catch (err) {
      // Past a limit of an as-needed order: it may still be given, with the reason.
      if (err instanceof ApiError && ['PRN_TOO_SOON', 'PRN_DAILY_MAX'].includes(err.code)) {
        setLimit(true);
      }
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={due === null ? tr('إعطاء جرعة') : tr('تسجيل الجرعة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || (needsNote && !note.trim())}
          onSave={() => void submit()}
        />
      }
    >
      {target.allergies ? (
        <Alert tone="bad" title={`${tr('الحساسية')}: ${target.allergies}`} />
      ) : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>
        {target.patient ? <b>{target.patient} · </b> : null}
        <b>{target.drug}</b> · <bdi>{target.dose}</bdi> · {tr(MED_ROUTE[target.route])}
      </p>
      <SelectField
        label={tr('ما حدث')}
        value={status}
        onChange={(e) => setStatus(e.target.value as DoseStatus)}
      >
        {choices.map((s) => (
          <option key={s} value={s}>
            {tr(DOSE_STATUS[s].text)}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('وقت الإعطاء (فارغ: الآن)')}
        type="datetime-local"
        value={at}
        onChange={(e) => setAt(e.target.value)}
      />
      {status === 'given' ? (
        <Field
          label={tr('الجرعة المعطاة إن اختلفت')}
          maxLength={100}
          value={dose}
          onChange={(e) => setDose(e.target.value)}
        />
      ) : null}
      <Field
        label={needsNote ? tr('السبب') : tr('ملاحظة (اختياري)')}
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </Dialog>
  );
}
