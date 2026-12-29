'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { clock, CLN } from './data';

/** Posts to the clinic API; `run` answers whether it went through. */
export function useSend() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(path: string, body: object): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/${path}`, { method: 'POST', body });
      setBusy(false);
      return true;
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
      return false;
    }
  }
  return { busy, error, run };
}

/** A time of day, left to right whatever the screen's direction. */
export const Time = ({ minute }: { minute: number }) => <bdi dir="ltr">{clock(minute)}</bdi>;

/** Voiding or stopping keeps the reason with the row. */
export function ReasonDialog({
  title,
  label,
  path,
  onClose,
  onSaved,
}: {
  title: string;
  label: string;
  path: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSend();
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !reason.trim()}
          label={tr('تأكيد')}
          onSave={() => void run(path, { reason: reason.trim() }).then((ok) => ok && onSaved())}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={label}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
