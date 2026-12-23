'use client';

import { useState, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { ASSETS_ERRORS } from '../../lib/messages/assets';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { tr } from '../../lib/i18n';

/** Asks for the reason, then posts the opposite entry. */
export function ReverseDialog({
  title,
  path,
  onClose,
  onDone,
  children,
}: {
  title: string;
  path: string;
  onClose: () => void;
  onDone: () => void;
  children: ReactNode;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(path, { method: 'POST', body: { reason: reason.trim() } });
      onDone();
    } catch (err) {
      setError(errorText(err, ASSETS_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={save}
          disabled={busy || !reason.trim()}
          label={tr('تأكيد العكس')}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>{children}</p>
      <Field
        label={tr('سبب العكس')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
