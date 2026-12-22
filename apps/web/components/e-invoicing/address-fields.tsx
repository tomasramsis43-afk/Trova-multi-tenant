'use client';

import { Field } from '../ui';

export interface AddressForm {
  street: string;
  buildingNo: string;
  district: string;
  city: string;
  postalCode: string;
}
export const EMPTY_ADDRESS: AddressForm = {
  street: '',
  buildingNo: '',
  district: '',
  city: '',
  postalCode: '',
};
type Stored = { [K in keyof AddressForm]?: string | null };

const KEYS = Object.keys(EMPTY_ADDRESS) as (keyof AddressForm)[];

export function addressForm(a: Stored): AddressForm {
  return Object.fromEntries(KEYS.map((k) => [k, a[k] ?? ''])) as unknown as AddressForm;
}
export function addressBody(f: AddressForm): { [K in keyof AddressForm]: string | null } {
  return Object.fromEntries(KEYS.map((k) => [k, f[k].trim() || null])) as {
    [K in keyof AddressForm]: string | null;
  };
}

const FIELDS: [keyof AddressForm, string, number, boolean][] = [
  ['buildingNo', 'رقم المبنى', 20, true],
  ['street', 'الشارع', 200, false],
  ['district', 'الحي', 100, false],
  ['city', 'المدينة', 100, false],
  ['postalCode', 'الرمز البريدي', 20, true],
];

/** The national address, part by part, as e-invoices need it. */
export function AddressFields({
  value,
  onChange,
  disabled,
}: {
  value: AddressForm;
  onChange: (patch: Partial<AddressForm>) => void;
  disabled?: boolean;
}) {
  return (
    <>
      {FIELDS.map(([key, label, max, digits]) => (
        <Field
          key={key}
          label={label}
          value={value[key]}
          maxLength={max}
          disabled={disabled}
          onChange={(e) => onChange({ [key]: e.target.value })}
          {...(digits ? { dir: 'ltr', inputMode: 'numeric' as const } : {})}
        />
      ))}
    </>
  );
}
