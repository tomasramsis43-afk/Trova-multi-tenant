'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { DialogButtons } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { FailureAlert, METER_UNIT, MNT, useMntAccess, useMntSave, type Equipment } from './data';

export const isReading = (v: string) => /^\d{1,10}(\.\d)?$/.test(v);

function ReadingDialog({
  equipment,
  canCorrect,
  onClose,
  onDone,
}: {
  equipment: Equipment;
  canCorrect: boolean;
  onClose: () => void;
  onDone: (raised: string[]) => void;
}) {
  const [value, setValue] = useState('');
  const [correction, setCorrection] = useState('');
  const { busy, failure, save } = useMntSave();
  return (
    <Dialog
      title={tr('تسجيل قراءة العداد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !isReading(value)}
          onSave={() =>
            void save(async () => {
              const made = await api<{ raised: string[] }>(
                `${MNT}/equipment/${equipment.id}/readings`,
                { method: 'POST', body: { value, ...(correction ? { correction } : {}) } },
              );
              onDone(made.raised);
            })
          }
        />
      }
    >
      <FailureAlert failure={failure} />
      <Field
        label={tr('القراءة ({unit})', { unit: tr(METER_UNIT[equipment.meter!.unit]) })}
        inputMode="decimal"
        dir="ltr"
        value={value}
        onChange={(e) => setValue(latin(e.target.value))}
      />
      {canCorrect ? (
        <SelectField
          label={tr('نوع القراءة')}
          value={correction}
          onChange={(e) => setCorrection(e.target.value)}
        >
          <option value="">{tr('قراءة عادية')}</option>
          <option value="mistake">{tr('تصحيح قراءة سُجلت خطأ')}</option>
          <option value="replaced">{tr('العداد استُبدل')}</option>
        </SelectField>
      ) : null}
    </Dialog>
  );
}

/** The meter of a device, on its page. */
export function MeterPanel({
  equipment,
  onChanged,
}: {
  equipment: Equipment;
  onChanged: () => void;
}) {
  const { may, access } = useMntAccess();
  const [reading, setReading] = useState(false);
  const [raised, setRaised] = useState(0);
  const m = equipment.meter;
  if (!m) return null;
  const record =
    access.subscription.writable &&
    equipment.isActive &&
    (may('orders.report') || may('orders.manage') || may('equipment.manage'));
  return (
    <section className="t-panel" aria-label={tr('العداد')}>
      <div className="t-panel-h">
        <h2>{tr('العداد')}</h2>
        {record ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-btn-sm t-push"
            onClick={() => setReading(true)}
          >
            {tr('تسجيل قراءة العداد')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b">
        <p>
          {m.value === null ? (
            tr('لم تُسجَّل قراءة بعد.')
          ) : (
            <>
              <b className="t-num">{m.value}</b> {tr(METER_UNIT[m.unit])}
              {m.on ? <span className="t-muted"> · {formatDate(m.on)}</span> : null}
            </>
          )}
        </p>
        {raised ? <Alert tone="info" title={tr('استحقت صيانة بالعداد وأُنشئ أمرها.')} /> : null}
      </div>
      {reading ? (
        <ReadingDialog
          equipment={equipment}
          canCorrect={may('equipment.manage')}
          onClose={() => setReading(false)}
          onDone={(ids) => {
            setReading(false);
            setRaised(ids.length);
            onChanged();
          }}
        />
      ) : null}
    </section>
  );
}
