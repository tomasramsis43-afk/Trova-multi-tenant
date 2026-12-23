'use client';

import { useId, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { MONEY } from '../sales/amounts';
import { fieldGrid, latin, Messages, useAction, useMoney } from '../sales/common';
import { Dialog, Field, SelectField } from '../ui';
import { LEADS, SOURCE, useOwners, type LeadDetail, type Stage } from './data';
import { tr } from '../../lib/i18n';

/** Creates an opportunity, or edits an open one. */
export function LeadDialog({
  lead,
  stages,
  onClose,
  onSaved,
}: {
  lead?: LeadDetail;
  stages: Stage[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { me } = useSession();
  const { currency } = useMoney();
  const { owners, ownerName } = useOwners();
  const notesId = useId();
  const [form, setForm] = useState({
    title: lead?.title ?? '',
    contactName: lead?.contactName ?? '',
    phone: lead?.phone ?? '',
    email: lead?.email ?? '',
    source: lead?.source ?? '',
    expectedValue: lead?.expectedValue ?? '',
    expectedClose: lead?.expectedClose ?? '',
    notes: lead?.notes ?? '',
    stageId: lead?.stageId ?? stages[0]?.id ?? '',
    ownerId: lead ? (lead.ownerId ?? '') : me.user.id,
  });
  const { busy, error, run } = useAction();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const valueOk = !form.expectedValue || MONEY.test(form.expectedValue);
  const valid = Boolean(form.title.trim() && form.stageId) && valueOk;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const text = (v: string) => v.trim() || null;
    const body = {
      title: form.title.trim(),
      contactName: text(form.contactName),
      phone: text(form.phone),
      email: text(form.email),
      source: form.source || null,
      expectedValue: form.expectedValue || null,
      expectedClose: form.expectedClose || null,
      notes: text(form.notes),
      stageId: form.stageId,
      // Only when it changed: whoever is in charge now may have left the company since.
      ...(!lead || form.ownerId !== (lead.ownerId ?? '') ? { ownerId: form.ownerId || null } : {}),
    };
    await run(async () => {
      const r = await api<{ id: string }>(lead ? `${LEADS}/${lead.id}` : LEADS, {
        method: lead ? 'PATCH' : 'POST',
        body,
      });
      onSaved(r.id);
    });
  }

  const known = owners.some((o) => o.userId === form.ownerId);
  return (
    <Dialog
      wide
      title={lead ? tr('تعديل الفرصة') : tr('فرصة جديدة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="lead-form"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
          >
            {tr('حفظ')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      <form id="lead-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <Field
          label={tr('ماذا يريد العميل؟')}
          placeholder={tr('مثال: تجهيز مكتب 20 موظفًا')}
          maxLength={200}
          required
          value={form.title}
          onChange={(e) => set({ title: e.target.value })}
        />
        <div style={fieldGrid}>
          <Field
            label={tr('اسم الشخص أو الجهة')}
            maxLength={200}
            value={form.contactName}
            onChange={(e) => set({ contactName: e.target.value })}
          />
          <Field
            label={tr('الجوال')}
            dir="ltr"
            maxLength={40}
            value={form.phone}
            onChange={(e) => set({ phone: latin(e.target.value) })}
          />
          <Field
            label={tr('البريد الإلكتروني')}
            type="email"
            dir="ltr"
            maxLength={254}
            value={form.email}
            onChange={(e) => set({ email: e.target.value })}
          />
          <SelectField
            label={tr('المصدر')}
            value={form.source}
            onChange={(e) => set({ source: e.target.value })}
          >
            <option value="">{tr('غير محدد')}</option>
            {Object.entries(SOURCE).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('القيمة المتوقعة ({currency})', { currency })}
            inputMode="decimal"
            dir="ltr"
            value={form.expectedValue}
            error={valueOk ? null : tr('مبلغ غير صحيح')}
            onChange={(e) => set({ expectedValue: latin(e.target.value) })}
          />
          <Field
            label={tr('تاريخ الإغلاق المتوقع')}
            type="date"
            value={form.expectedClose}
            onChange={(e) => set({ expectedClose: e.target.value })}
          />
          <SelectField
            label={tr('المرحلة')}
            value={form.stageId}
            onChange={(e) => set({ stageId: e.target.value })}
          >
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={tr('المسؤول')}
            value={form.ownerId}
            onChange={(e) => set({ ownerId: e.target.value })}
          >
            <option value="">{tr('بدون مسؤول')}</option>
            {form.ownerId && !known ? (
              <option value={form.ownerId}>{ownerName(form.ownerId)}</option>
            ) : null}
            {owners.map((o) => (
              <option key={o.userId} value={o.userId}>
                {ownerName(o.userId)}
              </option>
            ))}
          </SelectField>
        </div>
        <div className="t-field">
          <label className="t-label" htmlFor={notesId}>
            {tr('تفاصيل')}
          </label>
          <textarea
            id={notesId}
            className="t-textarea"
            maxLength={4000}
            value={form.notes}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </div>
      </form>
    </Dialog>
  );
}
