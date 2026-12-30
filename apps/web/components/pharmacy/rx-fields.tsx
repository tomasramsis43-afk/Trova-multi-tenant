'use client';

import { tr } from '../../lib/i18n';
import { grid } from '../purchases/common';
import { Field } from '../ui';

export interface Rx {
  rxNumber: string;
  doctor: string;
  recipientName: string;
  recipientId: string;
}

export const EMPTY_RX: Rx = { rxNumber: '', doctor: '', recipientName: '', recipientId: '' };

export const rxComplete = (rx: Rx) => Object.values(rx).every((v) => v.trim());

/** What the server takes: only the fields that were filled, or nothing at all. */
export function rxBody(rx: Rx): Partial<Rx> | undefined {
  const filled = Object.entries(rx)
    .map(([k, v]) => [k, v.trim()] as const)
    .filter(([, v]) => v);
  return filled.length ? (Object.fromEntries(filled) as Partial<Rx>) : undefined;
}

export function RxFields({
  value,
  onChange,
  required = false,
}: {
  value: Rx;
  onChange: (rx: Rx) => void;
  /** A controlled medicine is on the sale: all four are needed. */
  required?: boolean;
}) {
  const field = (key: keyof Rx, label: string) => (
    <Field
      label={label}
      maxLength={160}
      required={required}
      value={value[key]}
      onChange={(e) => onChange({ ...value, [key]: e.target.value })}
    />
  );
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
      <legend>
        {required
          ? tr('بيانات الوصفة والمستلم (مطلوبة للدواء المراقب)')
          : tr('بيانات الوصفة (اختياري)')}
      </legend>
      <div style={grid}>
        {field('rxNumber', tr('رقم الوصفة'))}
        {field('doctor', tr('اسم الطبيب'))}
        {field('recipientName', tr('اسم المستلم'))}
        {field('recipientId', tr('رقم هوية المستلم'))}
      </div>
    </fieldset>
  );
}
