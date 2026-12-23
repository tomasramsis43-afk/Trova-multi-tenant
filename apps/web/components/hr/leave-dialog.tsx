'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { useSession } from '../../lib/session';
import { DialogButtons, grid } from '../purchases/common';
import { latin } from '../sales/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { EMPLOYEES, LEAVE_TYPE, useSave, type LeaveType } from './data';

const PAY_HINT: Partial<Record<LeaveType, Record<string, string>>> = {
  sick: {
    SA: 'فارغة: 30 يومًا بأجر كامل ثم 60 يومًا بثلاثة أرباع الأجر ثم 30 يومًا بدون أجر.',
    EG: 'فارغة: 75%. عدّلها حسب قرار التأمين الصحي.',
  },
};

export function LeaveDialog({
  employee,
  onClose,
  onSaved,
}: {
  employee: { id: string; nameAr: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const { busy, error, save } = useSave();
  const [type, setType] = useState<LeaveType>('annual');
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [days, setDays] = useState('');
  const [percent, setPercent] = useState('');
  const [notes, setNotes] = useState('');
  const calendar =
    from && to
      ? Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000) + 1
      : 0;
  const daysOk = !days || (/^\d{1,3}(\.\d{1,2})?$/.test(days) && Number(days) > 0);
  const percentOk = /^\d{0,3}$/.test(percent) && Number(percent || 0) <= 100;
  const fits = daysOk && (calendar <= 0 || Number(days || 0) <= calendar);
  const valid = calendar > 0 && fits && percentOk;
  return (
    <Dialog
      title={`إجازة ${employee.nameAr}`}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          onSave={() =>
            void save(async () => {
              await api(`${EMPLOYEES}/${employee.id}/leaves`, {
                method: 'POST',
                body: {
                  type,
                  startDate: from,
                  endDate: to,
                  ...(days ? { days } : {}),
                  ...(percent && type !== 'unpaid' ? { payPercent: Number(percent) } : {}),
                  notes: notes.trim() || null,
                },
              });
              onSaved();
            })
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <SelectField
          label="نوع الإجازة"
          value={type}
          onChange={(e) => setType(e.target.value as LeaveType)}
        >
          {Object.entries(LEAVE_TYPE).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
        <Field
          label="من يوم"
          type="date"
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
            if (to < e.target.value) setTo(e.target.value);
          }}
        />
        <Field
          label="إلى يوم"
          type="date"
          value={to}
          error={calendar > 0 ? null : 'قبل يوم البداية'}
          onChange={(e) => setTo(e.target.value)}
        />
        <Field
          label="الأيام المحسوبة"
          inputMode="decimal"
          dir="ltr"
          placeholder={calendar > 0 ? String(calendar) : ''}
          value={days}
          hint="عدّلها لو في المدة عطلات لا تُحسب."
          error={fits ? null : 'لا تزيد على أيام المدة'}
          onChange={(e) => setDays(latin(e.target.value))}
        />
        {type === 'unpaid' ? null : (
          <Field
            label="نسبة الأجر %"
            inputMode="numeric"
            dir="ltr"
            placeholder={type === 'sick' ? '' : '100'}
            value={percent}
            hint={PAY_HINT[type]?.[access.company.countryCode]}
            error={percentOk ? null : 'من 0 إلى 100'}
            onChange={(e) => setPercent(latin(e.target.value))}
          />
        )}
        <Field
          label="ملاحظة"
          maxLength={1000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>
    </Dialog>
  );
}
