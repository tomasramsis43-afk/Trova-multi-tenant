'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DialogButtons, grid } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import { FailureAlert, MNT, PeopleOptions, useMntSave } from './data';
import { toIso, toLocalInput } from './format';

export const DURATIONS = [30, 60, 90, 120, 180, 240, 480];

/** Who goes, when, and for how long. */
export function VisitDialog({
  order,
  people,
  date,
  onClose,
  onDone,
}: {
  order: {
    id: string;
    visitAt?: string | null;
    visitMinutes?: number | null;
    assigneeId: string | null;
  };
  people: { userId: string; email: string }[];
  /** The day the calendar is on, offered when the order has no time yet. */
  date?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [assigneeId, setAssignee] = useState(order.assigneeId ?? '');
  const [at, setAt] = useState(
    order.visitAt ? toLocalInput(order.visitAt) : date ? `${date}T09:00` : '',
  );
  const [minutes, setMinutes] = useState(String(order.visitMinutes ?? 60));
  const { busy, failure, save } = useMntSave();
  const send = (body: object) =>
    void save(async () => {
      await api(`${MNT}/orders/${order.id}`, { method: 'PATCH', body });
      onDone();
    });
  return (
    <Dialog
      title={tr('جدولة الزيارة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('حفظ الموعد')}
          disabled={busy || !at}
          onSave={() =>
            send({
              assigneeId: assigneeId || null,
              visitAt: toIso(at),
              visitMinutes: Number(minutes),
            })
          }
        />
      }
    >
      <FailureAlert failure={failure} />
      <div style={grid}>
        <SelectField
          label={tr('الفني')}
          value={assigneeId}
          onChange={(e) => setAssignee(e.target.value)}
        >
          <PeopleOptions people={people} />
        </SelectField>
        <Field
          label={tr('الموعد')}
          type="datetime-local"
          value={at}
          onChange={(e) => setAt(e.target.value)}
        />
        <SelectField
          label={tr('المدة')}
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
        >
          {[...new Set([...DURATIONS, Number(minutes)])]
            .sort((a, b) => a - b)
            .map((n) => (
              <option key={n} value={n}>
                {tr('{n} دقيقة', { n })}
              </option>
            ))}
        </SelectField>
      </div>
      {order.visitAt ? (
        <button
          type="button"
          className="t-btn t-btn-danger-quiet t-btn-sm"
          disabled={busy}
          onClick={() => send({ visitAt: null })}
        >
          {tr('إلغاء الموعد')}
        </button>
      ) : null}
    </Dialog>
  );
}
