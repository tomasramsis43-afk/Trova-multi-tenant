'use client';

import { tr } from '../../lib/i18n';
import { Field, SelectField } from '../ui';

export interface ChequeValue {
  number: string;
  bankName: string;
  dueDate: string;
}

export const chequeReady = (c: ChequeValue) =>
  Boolean(c.number.trim() && c.bankName.trim() && c.dueDate);

/** "By cheque" on a receipt or payment form, and its terms when ticked. */
export function ChequeFields({
  value,
  onChange,
}: {
  value: ChequeValue | null;
  onChange: (v: ChequeValue | null) => void;
}) {
  return (
    <>
      <SelectField
        label={tr('طريقة السداد')}
        value={value ? 'cheque' : 'now'}
        onChange={(e) =>
          onChange(e.target.value === 'cheque' ? { number: '', bankName: '', dueDate: '' } : null)
        }
      >
        <option value="now">{tr('نقد أو تحويل')}</option>
        <option value="cheque">{tr('بشيك آجل')}</option>
      </SelectField>
      {value ? (
        <>
          <Field
            label={tr('رقم الشيك')}
            maxLength={60}
            value={value.number}
            onChange={(e) => onChange({ ...value, number: e.target.value })}
          />
          <Field
            label={tr('البنك')}
            maxLength={100}
            value={value.bankName}
            onChange={(e) => onChange({ ...value, bankName: e.target.value })}
          />
          <Field
            label={tr('تاريخ الاستحقاق')}
            type="date"
            value={value.dueDate}
            onChange={(e) => onChange({ ...value, dueDate: e.target.value })}
          />
        </>
      ) : null}
    </>
  );
}
