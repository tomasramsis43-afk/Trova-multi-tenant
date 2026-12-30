'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';

export interface Ask {
  key: string;
  label: string;
  type?: 'text' | 'date' | 'long';
  optional?: boolean;
  initial?: string;
}

export function Area({
  label,
  value,
  onChange,
  max = 2000,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  max?: number;
}) {
  return (
    <label className="t-field">
      <span className="t-label">{label}</span>
      <textarea
        className="t-input"
        rows={3}
        maxLength={max}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** A short form that sends what was typed; a field left empty is not sent. */
export function AskDialog({
  title,
  path,
  asks,
  onClose,
  onDone,
}: {
  title: string;
  path: string;
  asks: Ask[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(asks.map((a) => [a.key, a.initial ?? ''])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = asks.some((a) => !a.optional && !values[a.key]!.trim());

  async function save() {
    setBusy(true);
    setError(null);
    const body = Object.fromEntries(
      Object.entries(values).flatMap(([k, v]) => (v.trim() ? [[k, v.trim()]] : [])),
    );
    try {
      await api(path, { method: 'POST', body });
      onDone();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void save()} disabled={busy || missing} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {asks.map((a) => {
        const set = (value: string) => setValues((v) => ({ ...v, [a.key]: value }));
        return a.type === 'long' ? (
          <Area key={a.key} label={a.label} value={values[a.key]!} onChange={set} />
        ) : (
          <Field
            key={a.key}
            label={a.label}
            type={a.type ?? 'text'}
            maxLength={200}
            value={values[a.key]}
            onChange={(e) => set(e.target.value)}
          />
        );
      })}
    </Dialog>
  );
}
