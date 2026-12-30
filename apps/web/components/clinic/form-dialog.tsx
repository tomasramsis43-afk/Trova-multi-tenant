'use client';

import { useState, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog } from '../ui';

/** A dialog that sends one body and reports what the server refused. */
export function FormDialog({
  title,
  path,
  method = 'POST',
  body,
  ready,
  onClose,
  onDone,
  children,
}: {
  title: string;
  path: string;
  method?: 'POST' | 'PATCH';
  body: () => object;
  ready: boolean;
  onClose: () => void;
  onDone: () => void;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(path, { method, body: body() });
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
        <DialogButtons onClose={onClose} onSave={() => void save()} disabled={busy || !ready} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {children}
    </Dialog>
  );
}

export function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="t-row" style={{ gap: 8, alignItems: 'center' }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}
