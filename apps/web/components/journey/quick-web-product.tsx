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
  name: string;
  price: string;
  itemId: string;
  stocked: boolean;
  image: { file: File; id: string } | null;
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
  const done = useRef<Done | null>(null);
  const draft = useRef<string | null>(null);
  const value = parseAmount(price);
  const valid = Boolean(name.trim()) && value !== null && (toOrder || (qtyOk(qty) && costOk(cost)));

  function save() {
    if (!valid || busy || value === null) return;
    void run(async () => {
      let d = done.current;
      if (d?.name !== name.trim()) {
        const tax = saleTax(await api<TaxCode[]>('/v1/sales/tax-codes'), registered);
        if (!tax) throw new ApiError(400, 'TAX_CODE_NOT_FOUND', {});
        const itemId = await createItem(name.trim(), value, '', tax);
        d = done.current = {
          name: name.trim(),
          price: value,
          itemId,
          stocked: false,
          image: null,
        };
        draft.current = null;
      } else if (d.price !== value) {
        await api(`/v1/inventory/items/${d.itemId}`, {
          method: 'PATCH',
          body: { salePrice: value },
        });
        d.price = value;
      }
      if (!toOrder && !d.stocked) {
        const booked = await bookOpening([{ itemId: d.itemId, qty, unitCost: cost }], draft);
        if (booked === 'pending') setWaiting(true);
        d.stocked = true;
      }
      await api(`${SHOP}/products`, { method: 'POST', body: { itemIds: [d.itemId] } });
      const { rows } = await api<{ rows: { id: string; itemId: string }[] }>(
        `${SHOP}/products?limit=200&q=${encodeURIComponent(d.name.slice(0, 100))}`,
      );
      const product = rows.find((r) => r.itemId === d.itemId);
      if (!product) throw new ApiError(404, 'PRODUCT_NOT_FOUND', {});
      if (photo && d.image?.file !== photo) {
        d.image = { file: photo, id: await uploadImage(`${SHOP}/images`, photo) };
      }
      await api(`${SHOP}/products/${product.id}`, {
        method: 'PATCH',
        body: {
          isPublished: true,
          madeToOrder: toOrder,
          ...(photo && d.image ? { imageIds: [d.image.id] } : {}),
        },
      });
      done.current = null;
      draft.current = null;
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
        label={tr('سعر البيع قبل الضريبة')}
        inputMode="decimal"
        readOnly={busy}
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <Check label={tr('بصنعه عند الطلب، من غير مخزون')} checked={toOrder} onChange={setToOrder} />
      {toOrder ? null : (
        <>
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
