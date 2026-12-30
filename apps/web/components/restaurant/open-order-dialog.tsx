'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { orderPlaceText } from '../../lib/pos/orders';
import { latin } from '../sales/common';
import { Alert, Dialog, Field } from '../ui';
import { ZoneSelect } from './zone-select';
import { R, useRun, type OrderKind } from './data';
import { tr } from '../../lib/i18n';

/** Opens an order: guests for a table, who and where for takeaway and delivery. */
export function OpenOrderDialog({
  branchId,
  kind,
  table,
  onOpened,
  onClose,
}: {
  branchId: string;
  kind: OrderKind;
  table?: { id: string; name: string };
  onOpened: (id: string) => void;
  onClose: () => void;
}) {
  // One id for this dialog: pressing again after a lost answer cannot open a second order.
  const [id] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({ guests: '', customerName: '', phone: '', address: '' });
  const { busy, error, run } = useRun();
  const delivery = kind === 'delivery';
  const [zoneId, setZoneId] = useState('');
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const guests = latin(form.guests);
  const ready =
    (guests === '' || /^[1-9]\d{0,2}$/.test(guests)) &&
    (!delivery || (form.phone.trim() !== '' && form.address.trim() !== ''));

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!ready) return;
    await run(async () => {
      const made = await api<{ id: string }>(`${R}/orders`, {
        method: 'POST',
        body: {
          id,
          branchId,
          kind,
          ...(table ? { tableId: table.id } : {}),
          ...(guests ? { guests: Number(guests) } : {}),
          ...(form.customerName.trim() ? { customerName: form.customerName.trim() } : {}),
          ...(form.phone.trim() ? { phone: latin(form.phone) } : {}),
          ...(delivery ? { address: form.address.trim() } : {}),
          ...(delivery && zoneId ? { zoneId } : {}),
        },
      });
      onOpened(made.id);
    });
  }

  return (
    <Dialog
      title={tr('طلب جديد، {place}', {
        place: orderPlaceText({ kind, tableName: table?.name ?? null }),
      })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('تراجع')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary t-btn-lg"
            disabled={!ready || busy}
            aria-busy={busy}
            onClick={() => void submit()}
          >
            {tr('فتح الطلب')}
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <form onSubmit={submit} className="rs-form">
        {table ? (
          <Field
            label={tr('عدد الضيوف (اختياري)')}
            inputMode="numeric"
            autoFocus
            value={form.guests}
            onChange={set('guests')}
          />
        ) : (
          <>
            <Field
              label={delivery ? tr('اسم العميل') : tr('اسم العميل (اختياري)')}
              maxLength={200}
              autoFocus
              value={form.customerName}
              onChange={set('customerName')}
            />
            <Field
              label={delivery ? tr('الجوال') : tr('الجوال (اختياري)')}
              inputMode="tel"
              dir="ltr"
              maxLength={40}
              value={form.phone}
              onChange={set('phone')}
            />
            {delivery ? (
              <Field
                label={tr('العنوان')}
                maxLength={500}
                value={form.address}
                onChange={set('address')}
              />
            ) : null}
            {delivery ? (
              <ZoneSelect branchId={branchId} value={zoneId} onChange={setZoneId} />
            ) : null}
          </>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
