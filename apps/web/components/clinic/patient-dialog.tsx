'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, GENDER, useClinicAccess, type Insurer, type Patient } from './data';
import { tr } from '../../lib/i18n';

const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

/** Adds a patient, or edits a file. */
export function PatientDialog({
  patient,
  name,
  phone,
  onClose,
  onSaved,
  onStale,
}: {
  patient?: Patient;
  name?: string;
  phone?: string;
  onClose: () => void;
  onSaved: (id: string, name: string) => void;
  /** The file changed since this dialog was opened: it is to be read again. */
  onStale?: () => void;
}) {
  const { may } = useClinicAccess();
  const writesRecords = may('records.view') && may('records.write');
  const [before] = useState(() => ({
    name: patient?.name ?? name ?? '',
    phone: patient?.phone ?? phone ?? '',
    nationalId: patient?.nationalId ?? '',
    birthDate: patient?.birthDate ?? '',
    gender: patient?.gender ?? '',
    address: patient?.address ?? '',
    emergencyContact: patient?.emergencyContact ?? '',
    bloodGroup: patient?.medical?.bloodGroup ?? '',
    allergies: patient?.medical?.allergies ?? '',
    chronic: patient?.medical?.chronic ?? '',
    medicalNotes: patient?.medical?.medicalNotes ?? '',
    insurerId: patient?.insurance?.insurerId ?? '',
    memberNo: patient?.insurance?.memberNo ?? '',
    copayPercent: patient?.insurance?.copayPercent?.toString() ?? '',
    policyExpiry: patient?.insurance?.policyExpiry ?? '',
  }));
  // Taken with the values above: a newer file is never saved over with older ones.
  const [version] = useState(() => patient?.updatedAt);
  const insurers = useLoad(() => api<Insurer[]>(`${CLN}/insurers`), '', CLINIC_ERRORS);
  const [form, setForm] = useState(before);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const phoneOk = !form.phone.trim() || /^\+?[0-9 ()-]{6,20}$/.test(form.phone.trim());
  const idOk = !form.nationalId.trim() || /^[0-9A-Za-z-]{5,20}$/.test(form.nationalId.trim());

  const percentOk = !form.copayPercent || /^(100|\d{1,2})$/.test(form.copayPercent);

  async function submit() {
    setBusy(true);
    setError(null);
    const keys = (Object.keys(form) as (keyof typeof form)[]).filter(
      (k) => !patient || form[k] !== before[k],
    );
    const body = Object.fromEntries(
      keys
        .map((k) => {
          const v = form[k].trim() || null;
          return [k, k === 'copayPercent' && v !== null ? Number(v) : v] as const;
        })
        .filter(([, v]) => patient !== undefined || v !== null),
    );
    try {
      if (!patient) {
        const made = await api<{ id: string }>(`${CLN}/patients`, { method: 'POST', body });
        onSaved(made.id, form.name.trim());
      } else {
        if (keys.length) {
          await api(`${CLN}/patients/${patient.id}`, {
            method: 'PATCH',
            body: { ...body, expectedUpdatedAt: version },
          });
        }
        onSaved(patient.id, form.name.trim());
      }
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      if (err instanceof ApiError && err.code === 'PATIENT_CHANGED') onStale?.();
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={patient ? tr('تعديل بيانات المريض') : tr('مريض جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !form.name.trim() || !phoneOk || !idOk || !percentOk}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('اسم المريض')}
          maxLength={200}
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
        />
        <Field
          label={tr('الجوال')}
          inputMode="tel"
          dir="ltr"
          value={form.phone}
          error={phoneOk ? null : tr('رقم جوال غير صحيح')}
          onChange={(e) => set({ phone: latin(e.target.value) })}
        />
        <Field
          label={tr('رقم الهوية (اختياري)')}
          dir="ltr"
          value={form.nationalId}
          error={idOk ? null : tr('من 5 إلى 20 حرفًا أو رقمًا')}
          onChange={(e) => set({ nationalId: latin(e.target.value) })}
        />
        <Field
          label={tr('تاريخ الميلاد')}
          type="date"
          value={form.birthDate}
          onChange={(e) => set({ birthDate: e.target.value })}
        />
        <SelectField
          label={tr('النوع')}
          value={form.gender}
          onChange={(e) => set({ gender: e.target.value as typeof form.gender })}
        >
          <option value="">{tr('غير محدد')}</option>
          {Object.entries(GENDER).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('العنوان')}
          maxLength={500}
          value={form.address}
          onChange={(e) => set({ address: e.target.value })}
        />
        <Field
          label={tr('للتواصل في الطوارئ')}
          maxLength={200}
          value={form.emergencyContact}
          onChange={(e) => set({ emergencyContact: e.target.value })}
        />
        {insurers.data?.length ? (
          <SelectField
            label={tr('شركة التأمين')}
            value={form.insurerId}
            onChange={(e) => set({ insurerId: e.target.value })}
          >
            <option value="">{tr('بدون تأمين')}</option>
            {insurers.data
              .filter((i) => i.isActive || i.id === form.insurerId)
              .map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
          </SelectField>
        ) : null}
        {form.insurerId ? (
          <>
            <Field
              label={tr('رقم العضوية')}
              dir="ltr"
              maxLength={50}
              value={form.memberNo}
              onChange={(e) => set({ memberNo: latin(e.target.value) })}
            />
            <Field
              label={tr('نسبة تحمل المريض % (اختياري)')}
              hint={tr('فارغ: نسبة الشركة')}
              inputMode="numeric"
              dir="ltr"
              value={form.copayPercent}
              error={percentOk ? null : tr('من 0 إلى 100')}
              onChange={(e) => set({ copayPercent: latin(e.target.value) })}
            />
            <Field
              label={tr('انتهاء الوثيقة')}
              type="date"
              value={form.policyExpiry}
              onChange={(e) => set({ policyExpiry: e.target.value })}
            />
          </>
        ) : null}
        {writesRecords ? (
          <>
            <SelectField
              label={tr('فصيلة الدم')}
              value={form.bloodGroup}
              onChange={(e) => set({ bloodGroup: e.target.value })}
            >
              <option value="">{tr('غير محدد')}</option>
              {BLOOD.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('الحساسية')}
              maxLength={10000}
              value={form.allergies}
              onChange={(e) => set({ allergies: e.target.value })}
            />
            <Field
              label={tr('أمراض مزمنة')}
              maxLength={10000}
              value={form.chronic}
              onChange={(e) => set({ chronic: e.target.value })}
            />
            <Field
              label={tr('ملاحظات طبية')}
              maxLength={20000}
              value={form.medicalNotes}
              onChange={(e) => set({ medicalNotes: e.target.value })}
            />
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
