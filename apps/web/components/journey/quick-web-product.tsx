'use client';

import { useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { parseAmount } from '../../lib/pos/amount';
import { latin } from '../inventory/common';
import { Messages, useAction } from '../sales/common';
import { SHOP } from '../shop-admin/data';
import { uploadImage } from '../site-admin/image';
import { Check } from '../site-admin/fields';
import { Field } from '../ui';
import { createItem, saleTax, type TaxCode } from './quick-item';
import { bookOpening } from './quick-stock';
import { tr } from '../../lib/i18n';

const qtyOk = (v: string) => /^\d{1,10}(\.\d{1,4})?$/.test(v) && /[1-9]/.test(v);
const costOk = (v: string) => /^\d{1,12}(\.\d{1,6})?$/.test(v) && /[1-9]/.test(v);

/** What a try has done so far, so that trying again finishes it instead of adding a second one. */
interface Done {
  itemId: string;
  name: string;
  price: string;
  stocked: boolean;
}

/**
 * A product on the shop in one form: the item, what is on the shelf, its picture, published.
 */
export function QuickWebProduct({
  registered,
  onClose,
}: {
  registered: boolean;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState('');
  const [toOrder, setToOrder] = useState(false);
  const [photo, setPhoto] = useState<File | null>(null);
  const [added, setAdded] = useState(0);
  const [waiting, setWaiting] = useState(false);
  /** A new key empties the file picker after each product. */
  const [round, setRound] = useState(0);
  const { busy, error, run } = useAction();
  /** An item already made by a try that failed later: kept until the product is published. */
  const [made, setMade] = useState<Done | null>(null);
  const done = useRef<Done | null>(null);
  const asked = useRef<{ toOrder: boolean; id: string } | null>(null);
  const picture = useRef<{ file: File; id: string } | null>(null);
  const draft = useRef<string | null>(null);
  const value = parseAmount(price);
  const valid = Boolean(name.trim()) && value !== null && (toOrder || (qtyOk(qty) && costOk(cost)));

  function save() {
    if (!valid || busy || value === null) return;
    void run(async () => {
      // The picture first: one that cannot be read or sent leaves nothing behind.
      if (photo && picture.current?.file !== photo) {
        picture.current = { file: photo, id: await uploadImage(`${SHOP}/images`, photo) };
      }
      let d = done.current;
      if (!d) {
        const tax = saleTax(await api<TaxCode[]>('/v1/sales/tax-codes'), registered);
        if (!tax) throw new ApiError(400, 'TAX_CODE_NOT_FOUND', {});
        // Made to order keeps no stock, or its invoice would find none to take.
        // The same key for a repeated try, so a lost answer does not add the item twice.
        if (asked.current?.toOrder !== toOrder) {
          asked.current = { toOrder, id: crypto.randomUUID() };
        }
        let replayed = false;
        const itemId = await createItem(
          name.trim(),
          { gross: value },
          '',
          tax,
          'I',
          asked.current.id,
          () => (replayed = true),
          !toOrder,
        );
        // A repeated try may carry another name or price than the item that is already there.
        if (replayed) {
          await api(`/v1/inventory/items/${itemId}`, {
            method: 'PATCH',
            body: { salePriceGross: value, nameAr: name.trim(), nameEn: name.trim() },
          });
        }
        d = done.current = { itemId, name: name.trim(), price: value, stocked: false };
        setMade(d);
        draft.current = null;
      } else if (d.price !== value || d.name !== name.trim()) {
        await api(`/v1/inventory/items/${d.itemId}`, {
          method: 'PATCH',
          body: { salePriceGross: value, nameAr: name.trim(), nameEn: name.trim() },
        });
        d.price = value;
        d.name = name.trim();
      }
      if (!toOrder && !d.stocked) {
        const booked = await bookOpening([{ itemId: d.itemId, qty, unitCost: cost }], draft);
        if (booked === 'pending') setWaiting(true);
        d.stocked = true;
        setMade({ ...d });
      }
      await api(`${SHOP}/products`, { method: 'POST', body: { itemIds: [d.itemId] } });
      const { rows } = await api<{ rows: { id: string; itemId: string }[] }>(
        `${SHOP}/products?limit=200&q=${encodeURIComponent(d.name.slice(0, 100))}`,
      );
      const product = rows.find((r) => r.itemId === d.itemId);
      if (!product) throw new ApiError(404, 'PRODUCT_NOT_FOUND', {});
      await api(`${SHOP}/products/${product.id}`, {
        method: 'PATCH',
        body: {
          isPublished: true,
          madeToOrder: toOrder,
          ...(photo && picture.current ? { imageIds: [picture.current.id] } : {}),
        },
      });
      done.current = null;
      asked.current = null;
      picture.current = null;
      draft.current = null;
      setMade(null);
      setName('');
      setPrice('');
      setQty('');
      setCost('');
      setPhoto(null);
      setRound((n) => n + 1);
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
        label={tr('اسم المنتج')}
        maxLength={200}
        readOnly={busy}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={tr('سعر البيع (اللي العميل بيدفعه)')}
        hint={registered ? tr('الضريبة جوه السعر، والبرنامج يحسبها لوحده.') : undefined}
        inputMode="decimal"
        readOnly={busy}
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <Check
        label={tr('بصنعه عند الطلب، من غير مخزون')}
        checked={toOrder}
        disabled={busy || made !== null}
        onChange={setToOrder}
      />
      {toOrder ? null : (
        <>
          <Field
            label={tr('الكمية')}
            inputMode="decimal"
            dir="ltr"
            readOnly={busy || made?.stocked}
            value={qty}
            onChange={(e) => setQty(latin(e.target.value))}
          />
          <Field
            label={tr('تكلفة الوحدة')}
            inputMode="decimal"
            dir="ltr"
            readOnly={busy || made?.stocked}
            value={cost}
            onChange={(e) => setCost(latin(e.target.value))}
          />
        </>
      )}
      <label className="t-stack" key={round}>
        <span>{tr('الصورة (اختياري)')}</span>
        <input
          type="file"
          accept="image/webp,image/jpeg,image/png"
          disabled={busy}
          onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
        />
      </label>
      <div className="t-row">
        <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
          {tr('اعرضه في المتجر')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('تم')}
        </button>
      </div>
    </form>
  );
}
