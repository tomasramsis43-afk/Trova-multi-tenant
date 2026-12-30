'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid, isPrice, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, type Department, type Doctor } from './data';
import { tr } from '../../lib/i18n';

const NEW = 'new';

/** Adds a doctor, or edits one. A first department is made from its name right here. */
export function DoctorDialog({
  doctor,
  onClose,
  onSaved,
}: {
  doctor?: Doctor;
  onClose: () => void;
  onSaved: () => void;
}) {
  const departments = useLoad(() => api<Department[]>(`${CLN}/departments`), '', CLINIC_ERRORS);
  const branches = useLoad(
    () => api<{ id: string; nameAr: string; isActive?: boolean }[]>('/v1/branches'),
    '',
    CLINIC_ERRORS,
  );
  const members = useLoad(
    () => api<{ userId: string; login: string }[]>(`${CLN}/members`),
    '',
    CLINIC_ERRORS,
  );
  const [form, setForm] = useState({
    name: doctor?.name ?? '',
    departmentId: doctor?.department.id ?? '',
    departmentName: '',
    branchId: '',
    specialty: doctor?.specialty ?? '',
    phone: doctor?.phone ?? '',
    fee: doctor?.fee ?? '',
    slotMinutes: String(doctor?.slotMinutes ?? 20),
    room: doctor?.room ?? '',
    userId: doctor?.userId ?? '',
    isActive: doctor?.isActive ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const open = departments.data?.filter((d) => d.isActive || d.id === form.departmentId) ?? [];
  const department = form.departmentId || (departments.data && !open.length ? NEW : '');
  const branchId = form.branchId || branches.data?.find((b) => b.isActive !== false)?.id || '';
  const slot = Number(form.slotMinutes);
  const slotOk = /^\d{1,3}$/.test(form.slotMinutes) && slot >= 5 && slot <= 240;
  const feeOk = !form.fee || isPrice(form.fee);
  const valid = Boolean(
    form.name.trim() &&
    slotOk &&
    feeOk &&
    (department === NEW ? form.departmentName.trim() && branchId : department),
  );

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      let departmentId = department;
      if (department === NEW) {
        const made = await api<{ id: string }>(`${CLN}/departments`, {
          method: 'POST',
          body: { name: form.departmentName.trim(), branchId },
        });
        departmentId = made.id;
        set({ departmentId });
        departments.reload();
      }
      const body = {
        name: form.name.trim(),
        departmentId,
        specialty: form.specialty.trim() || null,
        phone: form.phone.trim() || null,
        fee: form.fee || '0',
        slotMinutes: slot,
        // An older server refuses a field it does not know: nothing empty is sent to it.
        ...(form.room.trim() || doctor?.room ? { room: form.room.trim() || null } : {}),
        userId: form.userId || null,
        ...(doctor ? { isActive: form.isActive } : {}),
      };
      await api(doctor ? `${CLN}/doctors/${doctor.id}` : `${CLN}/doctors`, {
        method: doctor ? 'PATCH' : 'POST',
        body,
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
      title={doctor ? tr('تعديل الطبيب') : tr('طبيب جديد')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!departments.data ? (
        <Pending error={departments.error} retry={departments.reload} />
      ) : (
        <div style={grid}>
          <Field
            label={tr('اسم الطبيب')}
            maxLength={200}
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
          />
          <SelectField
            label={tr('القسم')}
            value={department}
            onChange={(e) => set({ departmentId: e.target.value })}
          >
            <option value="">{tr('اختر القسم')}</option>
            {open.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
            <option value={NEW}>{tr('قسم جديد')}</option>
          </SelectField>
          {department === NEW ? (
            <>
              <Field
                label={tr('اسم القسم')}
                placeholder={tr('مثل: الباطنة، الأطفال، الأسنان')}
                maxLength={100}
                value={form.departmentName}
                onChange={(e) => set({ departmentName: e.target.value })}
              />
              {(branches.data?.length ?? 0) > 1 ? (
                <SelectField
                  label={tr('الفرع')}
                  value={branchId}
                  onChange={(e) => set({ branchId: e.target.value })}
                >
                  {branches.data!.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.nameAr}
                    </option>
                  ))}
                </SelectField>
              ) : null}
            </>
          ) : null}
          <Field
            label={tr('التخصص (اختياري)')}
            maxLength={200}
            value={form.specialty}
            onChange={(e) => set({ specialty: e.target.value })}
          />
          <Field
            label={tr('سعر الكشف')}
            inputMode="decimal"
            dir="ltr"
            value={form.fee}
            error={feeOk ? null : tr('رقم غير صحيح')}
            onChange={(e) => set({ fee: latin(e.target.value) })}
          />
          <Field
            label={tr('مدة الكشف بالدقائق')}
            inputMode="numeric"
            dir="ltr"
            value={form.slotMinutes}
            error={slotOk ? null : tr('من 5 إلى 240')}
            onChange={(e) => set({ slotMinutes: latin(e.target.value) })}
          />
          <Field
            label={tr('غرفة الكشف (اختياري)')}
            hint={tr('تظهر على شاشة النداء')}
            maxLength={40}
            value={form.room}
            onChange={(e) => set({ room: e.target.value })}
          />
          <Field
            label={tr('الجوال')}
            inputMode="tel"
            dir="ltr"
            value={form.phone}
            onChange={(e) => set({ phone: latin(e.target.value) })}
          />
          <SelectField
            label={tr('حسابه في البرنامج (اختياري)')}
            value={form.userId}
            onChange={(e) => set({ userId: e.target.value })}
          >
            <option value="">{tr('بدون حساب')}</option>
            {members.data?.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.login}
              </option>
            ))}
          </SelectField>
          {doctor ? (
            <label className="t-check">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => set({ isActive: e.target.checked })}
              />
              {tr('يستقبل حجوزات')}
            </label>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
