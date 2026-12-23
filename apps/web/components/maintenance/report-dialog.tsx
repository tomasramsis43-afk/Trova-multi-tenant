'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { DialogButtons, grid, Pending, useLoad } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import {
  FailureAlert,
  MNT,
  PeopleOptions,
  TextArea,
  useMntAccess,
  useMntSave,
  type Options,
} from './data';
import { toIso, toLocalInput } from './format';
import { tr } from '../../lib/i18n';

/** Reports a breakdown; a manager may also assign it and give it a due date. */
export function ReportDialog({
  equipmentId,
  onClose,
  onSaved,
}: {
  equipmentId?: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { may } = useMntAccess();
  const manage = may('orders.manage');
  const options = useLoad(() => api<Options>(`${MNT}/options`), '', MAINTENANCE_ERRORS);
  const [form, setForm] = useState({
    equipmentId: equipmentId ?? '',
    title: '',
    description: '',
    urgent: false,
    down: false,
    downFrom: '',
    assigneeId: '',
    dueDate: '',
  });
  const { busy, failure, save } = useMntSave();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const valid = Boolean(
    options.data && form.equipmentId && form.title.trim() && (!form.down || form.downFrom),
  );

  const submit = () =>
    save(async () => {
      const made = await api<{ id: string }>(`${MNT}/orders`, {
        method: 'POST',
        body: {
          equipmentId: form.equipmentId,
          title: form.title.trim(),
          description: form.description.trim() || undefined,
          urgent: form.urgent,
          downFrom: form.down ? toIso(form.downFrom) : undefined,
          assigneeId: form.assigneeId || undefined,
          dueDate: form.dueDate || undefined,
        },
      });
      onSaved(made.id);
    });

  return (
    <Dialog
      wide
      title={tr('الإبلاغ عن عطل')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() => void submit()}
          disabled={busy || !valid}
          label={tr('إرسال البلاغ')}
        />
      }
    >
      <FailureAlert failure={failure} />
      {!options.data ? (
        <Pending error={options.error} retry={options.reload} />
      ) : (
        <div style={grid}>
          <SelectField
            label={tr('المعدة')}
            value={form.equipmentId}
            onChange={(e) => set({ equipmentId: e.target.value })}
          >
            <option value="">{tr('اختر المعدة')}</option>
            {options.data.equipment.map((e) => (
              <option key={e.id} value={e.id}>
                {e.code} {e.name}
                {e.location ? ` (${e.location})` : ''}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('ما العطل؟')}
            maxLength={200}
            value={form.title}
            onChange={(e) => set({ title: e.target.value })}
          />
          <TextArea
            label={tr('التفاصيل (اختياري)')}
            value={form.description}
            onChange={(e) => set({ description: e.target.value })}
          />
          <label className="t-check">
            <input
              type="checkbox"
              checked={form.urgent}
              onChange={(e) => set({ urgent: e.target.checked })}
            />
            {tr('عاجل')}
          </label>
          <label className="t-check">
            <input
              type="checkbox"
              checked={form.down}
              onChange={(e) =>
                set({
                  down: e.target.checked,
                  downFrom: form.downFrom || toLocalInput(new Date()),
                })
              }
            />
            {tr('المعدة متوقفة')}
          </label>
          {form.down ? (
            <Field
              label={tr('متوقفة منذ')}
              type="datetime-local"
              max={toLocalInput(new Date())}
              value={form.downFrom}
              onChange={(e) => set({ downFrom: e.target.value })}
            />
          ) : null}
          {manage ? (
            <>
              <SelectField
                label={tr('المسؤول عن التنفيذ')}
                value={form.assigneeId}
                onChange={(e) => set({ assigneeId: e.target.value })}
              >
                <PeopleOptions people={options.data.people} />
              </SelectField>
              <Field
                label={tr('تاريخ الاستحقاق (اختياري)')}
                type="date"
                value={form.dueDate}
                onChange={(e) => set({ dueDate: e.target.value })}
              />
            </>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
