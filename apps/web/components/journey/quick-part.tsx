'use client';

import { useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { parseAmount } from '../../lib/pos/amount';
import { latin } from '../inventory/common';
import { Messages, useAction } from '../sales/common';
import { Field } from '../ui';
import { createItem, saleTax, type TaxCode } from './quick-item';
import { bookOpening } from './quick-stock';
import { tr } from '../../lib/i18n';

const qtyOk = (v: string) => /^\d{1,10}(\.\d{1,4})?$/.test(v) && /[1-9]/.test(v);
const costOk = (v: string) => /^\d{1,12}(\.\d{1,6})?$/.test(v) && /[1-9]/.test(v);

/** Spare parts one after the other: name, selling price, and what is on the shelf now. */
export function QuickPart({ registered, onClose }: { registered: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState('');
  const [added, setAdded] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const { busy, error, run } = useAction();
  // A retry after the balance failed finishes the part already made instead of adding another.
  const item = useRef<{ name: string; price: string; id: string } | null>(null);
  const draft = useRef<string | null>(null);
  // The id asked for the item of this name, so a try whose answer was lost finds it again.
  const asked = useRef<{ name: string; id: string } | null>(null);
  const value = parseAmount(price);
  const valid = Boolean(name.trim()) && value !== null && qtyOk(qty) && costOk(cost);

  function save() {
    if (!valid || busy || value === null) return;
    void run(async () => {
      if (item.current?.name !== name.trim()) {
        const tax = saleTax(await api<TaxCode[]>('/v1/sales/tax-codes'), registered);
        if (!tax) throw new ApiError(400, 'TAX_CODE_NOT_FOUND', {});
        if (asked.current?.name !== name.trim()) {
          asked.current = { name: name.trim(), id: crypto.randomUUID() };
        }
        let replayed = false;
        const id = await createItem(
          name.trim(),
          { gross: value },
          '',
          tax,
          'P',
          asked.current.id,
          () => {
            replayed = true;
          },
        );
        // The first try may have been sent with another price.
        if (replayed) {
          await api(`/v1/inventory/items/${id}`, {
            method: 'PATCH',
            body: { salePriceGross: value },
          });
        }
        item.current = { name: name.trim(), price: value, id };
        draft.current = null;
      } else if (item.current.price !== value) {
        await api(`/v1/inventory/items/${item.current.id}`, {
          method: 'PATCH',
          body: { salePriceGross: value },
        });
        item.current.price = value;
      }
      const done = await bookOpening([{ itemId: item.current.id, qty, unitCost: cost }], draft);
      if (done === 'pending') setWaiting(true);
      item.current = null;
      asked.current = null;
      draft.current = null;
      setName('');
      setPrice('');
      setQty('');
      setCost('');
      setAdded((n) => n + 1);
    });
  }

  return (
    <form
      className="t-stack"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Messages error={error} notice={added ? tr('أضفنا {n}', { n: added }) : null} />
      {waiting ? (
        <p className="t-muted">{tr('أرسلنا الرصيد للاعتماد، ويظهر بعد الموافقة.')}</p>
      ) : null}
      <Field
        label={tr('اسم القطعة')}
        maxLength={200}
        readOnly={busy}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={registered ? tr('سعر البيع شامل الضريبة') : tr('سعر البيع')}
        inputMode="decimal"
        readOnly={busy}
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <Field
        label={tr('الكمية')}
        inputMode="decimal"
        dir="ltr"
        readOnly={busy}
        value={qty}
        onChange={(e) => setQty(latin(e.target.value))}
      />
      <Field
        label={tr('تكلفة الوحدة')}
        inputMode="decimal"
        dir="ltr"
        readOnly={busy}
        value={cost}
        onChange={(e) => setCost(latin(e.target.value))}
      />
      <div className="t-row">
        <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
          {tr('أضف القطعة')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" disabled={busy} onClick={onClose}>
          {tr('تم')}
        </button>
      </div>
    </form>
  );
}
