'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, grid } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { Area } from './ask-dialog';
import { CLN } from './data';
import { CHECK, CHECK_KINDS, type CheckKind, type DeviceFile } from './equipment-data';

/** The planned checks of a device: how often each is owed and when next. */
export function PlansDialog({
  device,
  onClose,
  onSaved,
}: {
  device: DeviceFile;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [rows, setRows] = useState(() =>
    CHECK_KINDS.map((kind) => {
      const plan = device.plans.find((p) => p.kind === kind);
      return {
        kind,
        interval: plan ? String(plan.intervalDays) : '',
        nextDue: plan?.nextDue ?? '',
      };
    }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const whole = (v: string) => /^\d{1,4}$/.test(v) && Number(v) >= 1 && Number(v) <= 3650;
  const bad = rows.some((r) => (r.interval || r.nextDue) && !(whole(r.interval) && r.nextDue));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/devices/${device.id}/plans`, {
        method: 'PUT',
        body: {
          plans: rows
            .filter((r) => r.interval)
            .map((r) => ({ kind: r.kind, intervalDays: Number(r.interval), nextDue: r.nextDue })),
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
      wide
      title={tr('الفحوص الدورية')}
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} onSave={() => void save()} disabled={busy || bad} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p className="t-muted">{tr('اترك الفحص الذي لا يلزم هذا الجهاز فارغًا.')}</p>
      {rows.map((r, i) => {
        const set = (patch: object) =>
          setRows((all) => all.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        return (
          <fieldset key={r.kind} style={{ ...grid, border: 0, padding: 0, margin: 0 }}>
            <legend>
              <b>{tr(CHECK[r.kind])}</b>
            </legend>
            <Field
              label={tr('كل كم يوم')}
              inputMode="numeric"
              value={r.interval}
              onChange={(e) => set({ interval: e.target.value })}
            />
            <Field
              label={tr('الموعد القادم')}
              type="date"
              value={r.nextDue}
              onChange={(e) => set({ nextDue: e.target.value })}
            />
          </fieldset>
        );
      })}
    </Dialog>
  );
}

/** Records a check that was done, and whether the device passed it. */
export function CheckDialog({
  device,
  onClose,
  onSaved,
}: {
  device: DeviceFile;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<CheckKind>(device.plans[0]!.kind);
  const [date, setDate] = useState(today);
  const [passed, setPassed] = useState('');
  const [doneBy, setDoneBy] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/devices/${device.id}/checks`, {
        method: 'POST',
        body: {
          kind,
          date,
          passed: passed === 'pass',
          doneBy: doneBy.trim(),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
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
      title={tr('تسجيل فحص')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() => void save()}
          disabled={busy || !date || !passed || !doneBy.trim()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <SelectField
        label={tr('نوع الفحص')}
        value={kind}
        onChange={(e) => setKind(e.target.value as CheckKind)}
      >
        {device.plans.map((p) => (
          <option key={p.kind} value={p.kind}>
            {tr(CHECK[p.kind])}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('التاريخ')}
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <SelectField label={tr('النتيجة')} value={passed} onChange={(e) => setPassed(e.target.value)}>
        <option value="">{tr('اختر')}</option>
        <option value="pass">{tr('ناجح')}</option>
        <option value="fail">{tr('غير ناجح: يُعدّ الجهاز معطّلًا')}</option>
      </SelectField>
      <Field
        label={tr('من أجرى الفحص')}
        maxLength={200}
        value={doneBy}
        onChange={(e) => setDoneBy(e.target.value)}
      />
      <Area label={tr('ملاحظات')} value={notes} onChange={setNotes} />
    </Dialog>
  );
}
