'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { HOTEL_ERRORS } from '../../lib/messages/hotel';
import { DialogButtons, useLoad } from '../purchases/common';
import { Alert, Dialog, SelectField } from '../ui';
import { HOTEL, type BoardRoom } from './data';
import { useSave } from './dialogs';

/** Gives rooms that need cleaning to one worker, or takes the request back. */
export function CleaningDialog({
  rooms,
  onClose,
  onSaved,
}: {
  rooms: BoardRoom[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [picked, setPicked] = useState<string[]>(rooms.filter((r) => !r.cleaner).map((r) => r.id));
  const [userId, setUser] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const cleaners = useLoad(
    () => api<{ id: string; name: string }[]>(`${HOTEL}/cleaners`),
    '',
    HOTEL_ERRORS,
  );
  return (
    <Dialog
      title={tr('توزيع التنظيف')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !picked.length}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/rooms/assign`, {
                method: 'POST',
                body: { roomIds: picked, userId: userId || null },
              }),
            )
          }
        />
      }
    >
      {error || cleaners.error ? <Alert tone="bad" title={error ?? cleaners.error!} /> : null}
      <SelectField label={tr('العامل')} value={userId} onChange={(e) => setUser(e.target.value)}>
        <option value="">{tr('بدون عامل (إلغاء التوزيع)')}</option>
        {(cleaners.data ?? []).map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </SelectField>
      <fieldset>
        <legend>{tr('الغرف')}</legend>
        {rooms.map((r) => (
          <label key={r.id} className="t-row">
            <input
              type="checkbox"
              checked={picked.includes(r.id)}
              onChange={(e) =>
                setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))
              }
            />
            {r.number} · {r.type}
            {r.cleaner ? ` · ${r.cleaner}` : ''}
          </label>
        ))}
      </fieldset>
    </Dialog>
  );
}
