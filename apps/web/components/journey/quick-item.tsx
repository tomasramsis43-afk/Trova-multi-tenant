'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { parseAmount } from '../../lib/pos/amount';
import { useSession } from '../../lib/session';
import { Messages, useAction } from '../sales/common';
import { Field } from '../ui';
import { tr } from '../../lib/i18n';
import { saleTax, type TaxCode } from './sale-tax';

export { saleTax, type TaxCode };

const PAGE = 200;

/** The next free code of the form I-0001, as customers number themselves. */
export async function nextSku(skip: number, prefix = 'I'): Promise<string> {
  let last = 0;
  for (let offset = 0; ; offset += PAGE) {
    const rows = await api<{ sku: string }[]>(
      `/v1/inventory/items?q=${prefix}-&limit=${PAGE}&offset=${offset}`,
    );
    last = Math.max(
      last,
      ...rows.map((r) => Number(new RegExp(`^${prefix}-(\\d+)$`).exec(r.sku)?.[1] ?? 0)),
    );
    if (rows.length < PAGE) break;
  }
  return `${prefix}-${String(last + 1 + skip).padStart(4, '0')}`;
}

export async function createItem(
  name: string,
  /** Before tax, or `gross`: what the customer pays. */
  price: string | { gross: string },
  barcode: string,
  taxId: string,
  prefix = 'I',
  /** Kept across tries, so a lost answer does not add the item twice. */
  requestId?: string,
  /** Told when the item was already there from an earlier try, which may have had another price. */
  onReplay?: () => void,
  isStocked = true,
  tracking?: 'batch',
): Promise<string> {
  for (let skip = 0; ; skip++) {
    const sku = await nextSku(skip, prefix);
    try {
      const made = await api<{ id: string; replayed?: boolean }>('/v1/inventory/items', {
        method: 'POST',
        body: {
          sku,
          nameAr: name,
          nameEn: name,
          baseUnit: tr('قطعة'),
          ...(typeof price !== 'string'
            ? { salePriceGross: price.gross }
            : price
              ? { salePrice: price }
              : {}),
          ...(taxId ? { saleTaxCodeId: taxId } : {}),
          ...(tracking ? { tracking } : {}),
          ...(isStocked ? {} : { isStocked }),
          ...(barcode ? { barcode } : {}),
          ...(requestId ? { requestId } : {}),
        },
      });
      if (made.replayed) onReplay?.();
      return made.id;
    } catch (err) {
      // Someone else took the number meanwhile.
      if (!(err instanceof ApiError) || err.code !== 'SKU_TAKEN' || skip >= 4) throw err;
    }
  }
}

/** Items one after the other with a name and a price, as they come off the shelf. */
export function QuickItem({ registered, onClose }: { registered: boolean; onClose: () => void }) {
  const { access } = useSession();
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [barcode, setBarcode] = useState('');
  const [added, setAdded] = useState(0);
  const { busy, error, run } = useAction();
  const value = parseAmount(price);

  function save() {
    if (!name.trim() || value === null || busy) return;
    void run(async () => {
      const tax = saleTax(await api<TaxCode[]>('/v1/sales/tax-codes'), registered);
      if (!tax) throw new ApiError(400, 'TAX_CODE_NOT_FOUND', {});
      await createItem(name.trim(), { gross: value }, barcode.trim(), tax);
      setName('');
      setPrice('');
      setBarcode('');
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
      <Field
        label={tr('اسم الصنف')}
        maxLength={200}
        readOnly={busy}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={tr('سعر البيع (ما يدفعه العميل)')}
        hint={registered ? tr('السعر شامل الضريبة، ويحسبها البرنامج تلقائيًا.') : undefined}
        inputMode="decimal"
        readOnly={busy}
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <Field
        label={tr('الباركود (اختياري)')}
        dir="ltr"
        maxLength={64}
        readOnly={busy}
        value={barcode}
        onChange={(e) => setBarcode(e.target.value)}
      />
      <div className="t-row">
        <button
          type="submit"
          className="t-btn t-btn-primary"
          disabled={busy || !name.trim() || value === null}
        >
          {tr('أضف الصنف')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('تم')}
        </button>
      </div>
      {access.permissions.includes('inventory.items.manage') ? (
        <p className="t-hint">
          <Link href="/imports">{tr('هل لديك ملف Excel؟ استورد الأصناف منه')}</Link>
        </p>
      ) : null}
    </form>
  );
}
