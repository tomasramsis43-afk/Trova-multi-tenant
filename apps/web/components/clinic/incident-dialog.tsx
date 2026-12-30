'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { Area } from './ask-dialog';
import { clock, CLN, useClinicAccess, type PatientRow } from './data';
import { INCIDENT_SEVERITY, INCIDENT_TYPE } from './quality-data';

interface Options {
  branches: { id: string; nameAr: string }[];
  now: { date: string; minute: number };
}

/** Any member of the staff reports what happened, or what nearly did. */
export function IncidentDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { may } = useClinicAccess();
  const options = useLoad(() => api<Options>(`${CLN}/incident-options`), '', CLINIC_ERRORS);
  const [v, setV] = useState({
    branchId: '',
    date: '',
    time: '',
    place: '',
    type: '',
    severity: '',
    description: '',
    immediateAction: '',
  });
  const [hide, setHide] = useState(false);
  const [q, setQ] = useState('');
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const found = useLoad(
    async () =>
      patient || q.trim().length < 2
        ? []
        : (
            await api<{ rows: PatientRow[] }>(
              `${CLN}/patients?limit=6&q=${encodeURIComponent(q.trim())}`,
            )
          ).rows,
    `${patient?.id ?? ''}:${q.trim()}`,
    CLINIC_ERRORS,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const branches = options.data?.branches ?? [];
  const branchId = v.branchId || (branches.length === 1 ? branches[0]!.id : '');
  const date = v.date || options.data?.now.date || '';
  const time = v.time || (options.data ? clock(options.data.now.minute) : '');
  const set = (key: keyof typeof v) => (value: string) => setV((old) => ({ ...old, [key]: value }));
  const ready = branchId && date && time && v.place.trim() && v.type && v.severity;

  async function save() {
    setBusy(true);
    setError(null);
    const [h, m] = time.split(':').map(Number);
    try {
      await api(`${CLN}/incidents`, {
        method: 'POST',
        body: {
          branchId,
          date,
          minute: h! * 60 + m!,
          place: v.place.trim(),
          type: v.type,
          severity: v.severity,
          description: v.description.trim(),
          ...(v.immediateAction.trim() ? { immediateAction: v.immediateAction.trim() } : {}),
          ...(patient ? { patientId: patient.id } : {}),
          ...(hide ? { hideReporter: true } : {}),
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
      title={tr('تقرير حادث')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() => void save()}
          disabled={busy || !ready || !v.description.trim()}
          label={tr('إرسال التقرير')}
        />
      }
    >
      {error || options.error ? <Alert tone="bad" title={(error ?? options.error)!} /> : null}
      <div style={grid}>
        <SelectField
          label={tr('الفرع')}
          value={branchId}
          onChange={(e) => set('branchId')(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.nameAr}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('التاريخ')}
          type="date"
          value={date}
          onChange={(e) => set('date')(e.target.value)}
        />
        <Field
          label={tr('الساعة')}
          type="time"
          value={time}
          onChange={(e) => set('time')(e.target.value)}
        />
        <Field
          label={tr('المكان')}
          maxLength={200}
          value={v.place}
          onChange={(e) => set('place')(e.target.value)}
        />
        <SelectField
          label={tr('نوع الحادث')}
          value={v.type}
          onChange={(e) => set('type')(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {Object.entries(INCIDENT_TYPE).map(([key, text]) => (
            <option key={key} value={key}>
              {tr(text)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('درجة الخطورة')}
          value={v.severity}
          onChange={(e) => set('severity')(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {Object.entries(INCIDENT_SEVERITY).map(([key, text]) => (
            <option key={key} value={key}>
              {tr(text)}
            </option>
          ))}
        </SelectField>
      </div>
      <Area
        label={tr('ماذا حدث؟')}
        max={4000}
        value={v.description}
        onChange={set('description')}
      />
      <Area
        label={tr('الإجراء الفوري (اختياري)')}
        value={v.immediateAction}
        onChange={set('immediateAction')}
      />
      {may('patients.view') ? (
        patient ? (
          <p className="t-row">
            <span>
              {tr('المريض')}: <b>{patient.name}</b>
            </span>
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setPatient(null)}>
              {tr('إزالة')}
            </button>
          </p>
        ) : (
          <>
            <Field
              label={tr('المريض (اختياري): ابحث بالاسم أو رقم الملف')}
              maxLength={100}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {(found.data ?? []).map((p) => (
              <button
                key={p.id}
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setPatient({ id: p.id, name: p.name })}
              >
                {p.name} · {p.fileNo}
              </button>
            ))}
          </>
        )
      ) : null}
      <label className="t-row">
        <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
        {tr('إخفاء اسمي عن غير مسؤولي الجودة')}
      </label>
    </Dialog>
  );
}
