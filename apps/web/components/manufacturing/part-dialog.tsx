'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { tr } from '../../lib/i18n';
import { isQty, latin } from '../inventory/common';
import { DialogButtons } from '../purchases/common';
import { Dialog, Field } from '../ui';
import { FailureAlert, MFG, useMfgSave, type OrderDetail } from './data';
import { outputsOf } from './step-rows';

/** Part of the order comes out; the materials and the steps are settled at the last finish. */
export function PartDialog({
  order,
  onClose,
  onDone,
}: {
  order: OrderDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const [date, setDate] = useState(today());
  const [made, setMade] = useState('');
  const [lotCode, setLotCode] = useState('');
  const [expiryDate, setExpiry] = useState('');
  const [serials, setSerials] = useState('');
  const { busy, failure, save } = useMfgSave();
  const tracking = order.item.tracking;
  const outputs = outputsOf(tracking, [{ qty: made, lotCode, expiryDate }], serials, expiryDate);

  return (
    <Dialog
      title={tr('إنتاج جزئي')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || Boolean(outputs.problem) || !date}
          label={tr('تسجيل الإنتاج')}
          onSave={() =>
            void save(async () => {
              await api(`${MFG}/orders/${order.id}/finish`, {
                method: 'POST',
                body: {
                  date,
                  materials: [],
                  outputs: outputs.outputs,
                  partial: true,
                  expectedNo: order.completions.at(-1)?.no ?? 0,
                },
              });
              onDone();
            })
          }
        />
      }
    >
      <p className="t-muted">
        {tr('يأخذ الجزء المنتَج نصيبه من تكلفة الأمر حسب الكمية، ويبقى الأمر مفتوحًا للباقي.')}
      </p>
      <Field
        label={tr('تاريخ الإنتاج')}
        type="date"
        min={order.startedOn?.slice(0, 10)}
        max={today()}
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      {tracking === 'serial' ? (
        <Field
          label={tr('الأرقام التسلسلية (مفصولة بمسافة)')}
          dir="ltr"
          value={serials}
          onChange={(e) => setSerials(e.target.value.replace(/\s+/g, '\n'))}
        />
      ) : (
        <Field
          label={tr('الكمية المنتجة{nth}', { nth: '' })}
          inputMode="decimal"
          dir="ltr"
          value={made}
          error={made && !isQty(made) ? tr('كمية غير صحيحة') : null}
          onChange={(e) => setMade(latin(e.target.value))}
        />
      )}
      {tracking === 'batch' ? (
        <>
          <Field
            label={tr('تشغيلة المنتج{nth}', { nth: '' })}
            dir="ltr"
            maxLength={60}
            value={lotCode}
            onChange={(e) => setLotCode(e.target.value)}
          />
          <Field
            label={tr('تاريخ الانتهاء (اختياري)')}
            type="date"
            value={expiryDate}
            onChange={(e) => setExpiry(e.target.value)}
          />
        </>
      ) : null}
      <FailureAlert failure={failure} />
    </Dialog>
  );
}
