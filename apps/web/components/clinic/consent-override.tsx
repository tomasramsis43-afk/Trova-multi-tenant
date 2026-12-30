'use client';

import { useState } from 'react';
import { tr } from '../../lib/i18n';
import { DialogButtons } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import { useDoctors } from './data';

/** An urgent operation starts without consent on two doctors' word and a reason. */
export function OverrideDialog({
  busy,
  onClose,
  onConfirm,
}: {
  busy: boolean;
  onClose: () => void;
  onConfirm: (value: { doctorIds: [string, string]; reason: string }) => void;
}) {
  const doctors = useDoctors();
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [reason, setReason] = useState('');
  const active = Array.isArray(doctors.data) ? doctors.data.filter((d) => d.isActive) : [];
  return (
    <Dialog
      title={tr('بدء عملية عاجلة دون إقرار')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !first || !second || first === second || !reason.trim()}
          label={tr('تأكيد')}
          onSave={() => onConfirm({ doctorIds: [first, second], reason: reason.trim() })}
        />
      }
    >
      {[
        [tr('الطبيب الأول'), first, setFirst] as const,
        [tr('الطبيب الثاني'), second, setSecond] as const,
      ].map(([label, value, set]) => (
        <SelectField key={label} label={label} value={value} onChange={(e) => set(e.target.value)}>
          <option value="">{tr('اختر')}</option>
          {active.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </SelectField>
      ))}
      <Field
        label={tr('سبب الضرورة')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
