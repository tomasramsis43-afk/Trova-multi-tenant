'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { can } from '../../lib/nav';
import { parseAmount } from '../../lib/pos/amount';
import { useSession } from '../../lib/session';
import { latin } from '../inventory/common';
import { Messages, useAction } from '../sales/common';
import { Field } from '../ui';
import { nextSku, saleTax, type TaxCode } from './quick-item';
import { tr } from '../../lib/i18n';

export const UNITS = ['قطعة', 'متر', 'كيلو', 'لتر', 'لوح', 'علبة'];
export const qtyOk = (v: string) => /^\d{1,10}(\.\d{1,6})?$/.test(v) && /[1-9]/.test(v);

export interface Line {
  key: number;
  name: string;
  qty: string;
  unit: string;
}
export interface ItemRow {
  id: string;
  nameAr: string;
  baseUnit: string;
  isStocked?: boolean;
  isActive?: boolean;
}

/** The item of that exact name, so that a second product, or a second try, does not double it. */
export async function findItem(name: string, stocked = true): Promise<ItemRow | null> {
  const rows = await api<ItemRow[]>(`/v1/inventory/items?q=${encodeURIComponent(name)}&limit=200`);
  return (
    rows.find(
      (r) => r.nameAr === name && r.isActive !== false && (r.isStocked !== false) === stocked,
    ) ?? null
  );
}

export async function createItem(prefix: string, name: string, unit: string, more: object) {
  for (let skip = 0; ; skip++) {
    const sku = await nextSku(skip, prefix);
    try {
      return await api<{ id: string }>('/v1/inventory/items', {
        method: 'POST',
        body: { sku, nameAr: name, nameEn: name, baseUnit: unit, ...more },
      });
    } catch (err) {
      // Someone else took the number meanwhile.
      if (!(err instanceof ApiError) || err.code !== 'SKU_TAKEN' || skip >= 4) throw err;
    }
  }
}

/** A first product and what one piece of it takes: the materials are made on the way. */
export function QuickProduct({
  registered,
  onDone,
  onCancel,
}: {
  registered: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { access } = useSession();
  const costs = can(access, 'manufacturing.costs.view');
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [wages, setWages] = useState('');
  const [lines, setLines] = useState<Line[]>([{ key: 0, name: '', qty: '', unit: UNITS[0]! }]);
  const { busy, error, run } = useAction();

  const sale = price.trim() ? parseAmount(latin(price)) : '';
  const labour = wages.trim() ? parseAmount(latin(wages)) : '';
  const used = lines.filter((l) => l.name.trim() || l.qty);
  const names = used.map((l) => l.name.trim());
  const [clash, setClash] = useState<string | null>(null);
  const problem =
    sale === null || labour === null
      ? tr('مبلغ غير صحيح')
      : !name.trim()
        ? tr('اكتب اسم المنتج')
        : !used.length || used.some((l) => !l.name.trim() || !qtyOk(l.qty) || !l.unit.trim())
          ? tr('اكتب اسم كل مادة خام وكميتها ووحدتها')
          : new Set(names).size !== names.length || names.includes(name.trim())
            ? tr('المادة الخام مكررة أو تحمل اسم المنتج نفسه')
            : null;
  const valid = !problem;

  function save() {
    if (!valid || busy) return;
    void run(async () => {
      // Materials get the tax too, so that buying them does not stop to ask for it.
      // Without the right to read the codes (no sales app), an unpriced product goes without.
      const codes = await api<TaxCode[]>('/v1/sales/tax-codes').catch((err) => {
        if (sale) throw err;
        return [] as TaxCode[];
      });
      const taxId = saleTax(codes, registered);
      if (sale && !taxId) throw new ApiError(400, 'TAX_CODE_NOT_FOUND', {});
      // Everything is looked up before anything is made: an item that is already there keeps its
      // unit, and a quantity written in another one would be wrong without a word.
      setClash(null);
      const found: (ItemRow | null)[] = [];
      for (const l of used) found.push(await findItem(l.name.trim()));
      const other = used.findIndex((l, i) => found[i] && found[i]!.baseUnit !== l.unit.trim());
      if (other >= 0) {
        setClash(
          tr('«{name}» مسجلة بوحدة «{unit}». اكتب الكمية بالوحدة نفسها.', {
            name: used[other]!.name.trim(),
            unit: found[other]!.baseUnit,
          }),
        );
        return;
      }
      const recipeLines: { itemId: string; qty: string }[] = [];
      for (const [i, l] of used.entries()) {
        const id =
          found[i]?.id ??
          (await createItem(
            'M',
            l.name.trim(),
            l.unit.trim(),
            taxId ? { saleTaxCodeId: taxId } : {},
          ))!.id;
        recipeLines.push({ itemId: id, qty: l.qty });
      }
      const priced = sale ? { salePrice: sale, saleTaxCodeId: taxId } : null;
      const existing = await findItem(name.trim());
      // The price typed here is the one meant.
      if (existing && priced) {
        await api(`/v1/inventory/items/${existing.id}`, { method: 'PATCH', body: priced });
      }
      const product =
        existing?.id ?? (await createItem('P', name.trim(), tr('قطعة'), priced ?? {}))!.id;
      await api('/v1/manufacturing/recipes', {
        method: 'POST',
        body: {
          itemId: product,
          outputQty: '1',
          ...(costs && labour ? { labourCost: labour } : {}),
          lines: recipeLines,
        },
      });
      onDone();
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
      <Messages error={clash ?? error} />
      <Field
        label={tr('اسم المنتج')}
        maxLength={200}
        readOnly={busy}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={registered ? tr('سعر البيع قبل الضريبة (اختياري)') : tr('سعر البيع (اختياري)')}
        inputMode="decimal"
        readOnly={busy}
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      {costs ? (
        <Field
          label={tr('أجور القطعة الواحدة (اختياري)')}
          inputMode="decimal"
          readOnly={busy}
          value={wages}
          onChange={(e) => setWages(e.target.value)}
        />
      ) : null}
      <p className="t-hint">{tr('المواد الخام للقطعة الواحدة')}</p>
      <RecipeLines lines={lines} busy={busy} onChange={setLines} />
      {problem && (name || used.length || price || wages) ? (
        <p className="t-muted">{problem}</p>
      ) : null}
      <div className="t-row">
        <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
          {tr('احفظ المنتج')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" onClick={onCancel}>
          {tr('إغلاق')}
        </button>
      </div>
    </form>
  );
}

/** The rows of what one piece takes. */
export function RecipeLines({
  lines,
  busy,
  onChange,
}: {
  lines: Line[];
  busy: boolean;
  onChange: (next: Line[]) => void;
}) {
  const patch = (key: number, next: Partial<Line>) =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...next } : l)));
  return (
    <>
      <datalist id="journey-units">
        {UNITS.map((u) => (
          <option key={u} value={u} />
        ))}
      </datalist>
      {lines.map((l, i) => {
        const n = i + 1;
        return (
          <div
            key={l.key}
            role="group"
            aria-label={tr('المادة الخام {n}', { n })}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 8,
              padding: 12,
              border: '1px solid var(--border)',
              borderRadius: 'var(--r-md)',
            }}
          >
            <div style={{ gridColumn: '1 / -1' }}>
              <Field
                label={tr('اسم المادة الخام')}
                aria-label={tr('اسم المادة الخام {n}', { n })}
                maxLength={200}
                readOnly={busy}
                value={l.name}
                onChange={(e) => patch(l.key, { name: e.target.value })}
              />
            </div>
            <Field
              label={tr('الكمية')}
              aria-label={tr('الكمية {n}', { n })}
              inputMode="decimal"
              dir="ltr"
              readOnly={busy}
              value={l.qty}
              onChange={(e) => patch(l.key, { qty: latin(e.target.value) })}
            />
            <Field
              label={tr('الوحدة')}
              aria-label={tr('الوحدة {n}', { n })}
              list="journey-units"
              maxLength={20}
              readOnly={busy}
              value={l.unit}
              onChange={(e) => patch(l.key, { unit: e.target.value })}
            />
          </div>
        );
      })}
      <button
        type="button"
        className="t-btn t-btn-secondary t-btn-sm"
        style={{ alignSelf: 'flex-start' }}
        disabled={busy || lines.length >= 50}
        onClick={() =>
          onChange([...lines, { key: lines.at(-1)!.key + 1, name: '', qty: '', unit: UNITS[0]! }])
        }
      >
        {tr('مادة خام أخرى')}
      </button>
    </>
  );
}
