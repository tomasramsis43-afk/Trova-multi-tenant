'use client';

import { add, div, mul, roundToCurrency } from '@trova/money';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { isExactAmount } from '../sales/amounts';
import { Field, SelectField } from '../ui';

export interface WithholdingRate {
  id: string;
  name: string;
  rate: string;
}
export interface WithholdingValue {
  rateId: string;
  base: string;
}

/** What is held back, and the cash plus it: what the invoices are settled by. */
export function withheldOf(
  rates: WithholdingRate[],
  value: WithholdingValue | null,
  amount: string,
  currency: string,
): { ok: boolean; withheld: string; gross: string } {
  const rate = rates.find((r) => r.id === value?.rateId);
  if (!value) return { ok: true, withheld: '0', gross: amount };
  if (!rate || !isExactAmount(value.base, currency)) {
    return { ok: false, withheld: '0', gross: amount };
  }
  const withheld = roundToCurrency(div(mul(value.base, rate.rate), '100', 10), currency);
  return { ok: true, withheld, gross: add(amount || '0', withheld) };
}

/** Nothing shows until the company has switched withholding on and typed a rate. */
export function WithholdingFields({
  rates,
  value,
  onChange,
  withheld,
}: {
  rates: WithholdingRate[];
  value: WithholdingValue | null;
  onChange: (v: WithholdingValue | null) => void;
  withheld: string;
}) {
  if (!rates.length) return null;
  return (
    <>
      <SelectField
        label={tr('ضريبة الاستقطاع')}
        value={value?.rateId ?? ''}
        onChange={(e) =>
          onChange(e.target.value ? { rateId: e.target.value, base: value?.base ?? '' } : null)
        }
      >
        <option value="">{tr('بدون')}</option>
        {rates.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name} ({r.rate}%)
          </option>
        ))}
      </SelectField>
      {value ? (
        <Field
          label={tr('المبلغ الخاضع للاستقطاع')}
          hint={tr('المستقطع {amount}. وزّع على الفواتير المبلغ النقدي مع المستقطع كاملًا.', {
            amount: withheld,
          })}
          dir="ltr"
          inputMode="decimal"
          value={value.base}
          required
          onChange={(e) => onChange({ ...value, base: latin(e.target.value) })}
        />
      ) : null}
    </>
  );
}
