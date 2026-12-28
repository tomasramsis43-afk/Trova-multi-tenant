'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../lib/messages/distribution';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { DIST, type Rep } from './data';

/** Adds a rep, which also opens their van's warehouse, or edits one. */
export function RepDialog({
  rep,
  onClose,
  onSaved,
}: {
  rep?: Rep;
  onClose: () => void;
  onSaved: () => void;
}) {
  const branches = useLoad(
    () => api<{ id: string; nameAr: string; isActive?: boolean }[]>('/v1/branches'),
    '',
    DISTRIBUTION_ERRORS,
  );
  const members = useLoad(
    () => api<{ userId: string; login: string }[]>(`${DIST}/members`),
    '',
    DISTRIBUTION_ERRORS,
  );
  const [form, setForm] = useState({
    name: rep?.name ?? '',
    userId: rep?.userId ?? '',
    phone: rep?.phone ?? '',
    vehiclePlate: rep?.vehiclePlate ?? '',
    branchId: rep?.branchId ?? '',
    isActive: rep?.isActive ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const branchId = form.branchId || branches.data?.find((b) => b.isActive !== false)?.id || '';
  const valid = Boolean(form.name.trim() && (rep || branchId));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: form.name.trim(),
        userId: form.userId || null,
        phone: form.phone.trim() || null,
        vehiclePlate: form.vehiclePlate.trim() || null,
        ...(rep ? { isActive: form.isActive } : { branchId }),
      };
      await api(rep ? `${DIST}/reps/${rep.id}` : `${DIST}/reps`, {
        method: rep ? 'PATCH' : 'POST',
        body,
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, DISTRIBUTION_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={rep ? tr('تعديل المندوب') : tr('مندوب جديد')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('اسم المندوب')}
          maxLength={120}
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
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
        <Field
          label={tr('الجوال')}
          inputMode="tel"
          dir="ltr"
          value={form.phone}
          onChange={(e) => set({ phone: latin(e.target.value) })}
        />
        <Field
          label={tr('لوحة السيارة (اختياري)')}
          maxLength={30}
          value={form.vehiclePlate}
          onChange={(e) => set({ vehiclePlate: e.target.value })}
        />
        {!rep && (branches.data?.length ?? 0) > 1 ? (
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
        {rep ? (
          <label className="t-check">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => set({ isActive: e.target.checked })}
            />
            {tr('يعمل حاليًا')}
          </label>
        ) : null}
      </div>
    </Dialog>
  );
}
