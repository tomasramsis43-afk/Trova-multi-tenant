'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { PHARMACY_ERRORS } from '../../lib/messages/pharmacy';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { PHARM } from './data';

export interface Patient {
  id: string;
  name: string;
  phone: string;
  allergies?: string | null;
  chronic: string | null;
  notes?: string | null;
}

export function PatientDialog({
  patient,
  onClose,
  onSaved,
}: {
  patient?: Patient;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [form, setForm] = useState({
    name: patient?.name ?? '',
    phone: patient?.phone ?? '',
    allergies: patient?.allergies ?? '',
    chronic: patient?.chronic ?? '',
    notes: patient?.notes ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const phone = latin(form.phone).replace(/\D/g, '');
  const valid = Boolean(form.name.trim() && /^\d{7,15}$/.test(phone));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const saved = await api<{ id: string }>(
        patient ? `${PHARM}/patients/${patient.id}` : `${PHARM}/patients`,
        {
          method: patient ? 'PATCH' : 'POST',
          body: {
            name: form.name.trim(),
            phone,
            allergies: form.allergies.trim() || null,
            chronic: form.chronic.trim() || null,
            notes: form.notes.trim() || null,
          },
        },
      );
      onSaved(saved.id);
    } catch (err) {
      setError(errorText(err, PHARMACY_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={patient ? tr('بيانات المريض') : tr('ملف مريض جديد')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('اسم المريض')}
          maxLength={160}
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
        />
        <Field
          label={tr('الجوال')}
          hint={tr('به يرتبط كل بيع بملف المريض.')}
          inputMode="numeric"
          dir="ltr"
          maxLength={20}
          value={form.phone}
          onChange={(e) => set({ phone: e.target.value })}
        />
        <Field
          label={tr('الحساسية (اختياري)')}
          maxLength={500}
          value={form.allergies}
          onChange={(e) => set({ allergies: e.target.value })}
        />
        <Field
          label={tr('أمراض مزمنة (اختياري)')}
          maxLength={500}
          value={form.chronic}
          onChange={(e) => set({ chronic: e.target.value })}
        />
        <Field
          label={tr('ملاحظات (اختياري)')}
          maxLength={1000}
          value={form.notes}
          onChange={(e) => set({ notes: e.target.value })}
        />
      </div>
    </Dialog>
  );
}
