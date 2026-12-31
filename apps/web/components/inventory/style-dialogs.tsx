'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { Segments } from '../sales/common';
import { Alert, Dialog, Field, Loading, SelectField } from '../ui';
import { formatQty, latin, PRICE_RE, inventoryMessage } from './common';

interface Choice {
  id: string;
  code?: string;
  nameAr: string;
  rate?: string;
  isActive: boolean;
}

type PriceMode = 'gross' | 'net';

/** Sizes or colours typed with Arabic or Latin commas, each once. */
export function listOf(text: string): string[] {
  const seen = new Set<string>();
  return text
    .split(/[,،\n]/)
    .map((v) => v.trim())
    .filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()));
}

const priceBody = (price: string, mode: PriceMode): Record<string, string> =>
  !price ? {} : mode === 'gross' ? { salePriceGross: price } : { salePrice: price };

/** A new model: its sizes and colours, and every pairing becomes an item. */
export function NewStyleDialog({
  taxes,
  categories,
  defaultMode,
  onDone,
  onClose,
}: {
  taxes: Choice[] | undefined;
  categories: Choice[] | undefined;
  defaultMode: PriceMode;
  onDone: () => Promise<void>;
  onClose: () => void;
}) {
  const [form, setForm] = useState({
    nameAr: '',
    nameEn: '',
    skuPrefix: '',
    sizes: '',
    colors: '',
    baseUnit: 'قطعة',
    price: '',
    mode: defaultMode,
    taxId: '',
    categoryId: '',
  });
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sizes = listOf(form.sizes);
  const colors = listOf(form.colors);
  const count =
    (sizes.length || 1) * (colors.length || 1) * (sizes.length || colors.length ? 1 : 0);
  const price = latin(form.price);
  const priceBad = price !== '' && !PRICE_RE.test(price);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (priceBad) return;
    setBusy(true);
    setError(null);
    try {
      await api('/v1/inventory/item-styles', {
        method: 'POST',
        body: {
          requestId,
          nameAr: form.nameAr.trim(),
          nameEn: form.nameEn.trim() || null,
          skuPrefix: form.skuPrefix.trim(),
          sizes,
          colors,
          baseUnit: form.baseUnit.trim(),
          ...priceBody(price, form.mode),
          saleTaxCodeId: form.taxId || null,
          categoryId: form.categoryId || null,
        },
      });
      await onDone();
      onClose();
    } catch (err) {
      setError(inventoryMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('موديل بمقاسات وألوان')}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="style-form"
            className="t-btn t-btn-primary"
            disabled={busy || priceBad || !count}
          >
            {count ? tr('إنشاء {n} صنفًا', { n: count }) : tr('حفظ')}
          </button>
        </>
      }
    >
      <form id="style-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        {error ? <Alert tone="bad" title={error} /> : null}
        <Field
          label={tr('اسم الموديل بالعربية')}
          value={form.nameAr}
          onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
          required
          maxLength={120}
        />
        <Field
          label={tr('الاسم بالإنجليزية')}
          hint={tr('اختياري')}
          value={form.nameEn}
          onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
          maxLength={120}
          dir="ltr"
        />
        <Field
          label={tr('بداية رمز الأصناف')}
          hint={tr('تأخذ الأصناف الرمز ثم رقمًا متسلسلًا، مثل TS-01')}
          value={form.skuPrefix}
          onChange={(e) => setForm({ ...form, skuPrefix: e.target.value })}
          required
          pattern="[0-9A-Za-z._\-]{1,30}"
          title={tr('حروف إنجليزية وأرقام و . _ -')}
          dir="ltr"
        />
        <Field
          label={tr('المقاسات')}
          hint={tr('افصل بينها بفاصلة، مثل: S، M، L')}
          value={form.sizes}
          onChange={(e) => setForm({ ...form, sizes: e.target.value })}
        />
        <Field
          label={tr('الألوان')}
          hint={tr('افصل بينها بفاصلة، مثل: أبيض، أسود')}
          value={form.colors}
          onChange={(e) => setForm({ ...form, colors: e.target.value })}
        />
        <Field
          label={tr('وحدة الأساس')}
          value={form.baseUnit}
          onChange={(e) => setForm({ ...form, baseUnit: e.target.value })}
          required
          maxLength={20}
        />
        <div className="t-row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 180px' }}>
            <Field
              label={tr('سعر البيع')}
              value={form.price}
              onChange={(e) => setForm({ ...form, price: e.target.value })}
              inputMode="decimal"
              dir="ltr"
              error={priceBad ? tr('رقم موجب بحد أقصى 6 كسور') : null}
            />
          </div>
          <div style={{ marginTop: 22 }}>
            <Segments<PriceMode>
              label={tr('السعر المكتوب')}
              value={form.mode}
              options={[
                ['gross', tr('شامل الضريبة')],
                ['net', tr('قبل الضريبة')],
              ]}
              onChange={(mode) => setForm({ ...form, mode })}
            />
          </div>
        </div>
        {taxes ? (
          <SelectField
            label={tr('ضريبة البيع')}
            value={form.taxId}
            onChange={(e) => setForm({ ...form, taxId: e.target.value })}
          >
            <option value="">{tr('بدون')}</option>
            {taxes
              .filter((t) => t.isActive)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code} - {t.nameAr}
                </option>
              ))}
          </SelectField>
        ) : null}
        {categories?.length ? (
          <SelectField
            label={tr('المجموعة')}
            value={form.categoryId}
            onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
          >
            <option value="">{tr('بدون')}</option>
            {categories
              .filter((c) => c.isActive)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nameAr}
                </option>
              ))}
          </SelectField>
        ) : null}
      </form>
    </Dialog>
  );
}

interface Style {
  id: string;
  nameAr: string;
  sizes: string[];
  colors: string[];
  items: {
    id: string;
    sku: string;
    size: string | null;
    color: string | null;
    salePrice: string | null;
    salePriceGross: string | null;
    isActive: boolean;
  }[];
}

/** One model: what is on hand by size and colour, a new price for all of it, more sizes. */
export function StyleStockDialog({
  styleId,
  manage,
  seeStock,
  onChanged,
  onClose,
}: {
  styleId: string;
  manage: boolean;
  seeStock: boolean;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const [style, setStyle] = useState<Style | null>(null);
  const [onHand, setOnHand] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [price, setPrice] = useState('');
  const [mode, setMode] = useState<PriceMode>('gross');
  const [name, setName] = useState('');
  const [sizes, setSizes] = useState('');
  const [colors, setColors] = useState('');

  const load = useCallback(async () => {
    const [view, stock] = await Promise.all([
      api<Style>(`/v1/inventory/item-styles/${styleId}`),
      seeStock ? api<Record<string, string>>(`/v1/inventory/item-styles/${styleId}/stock`) : null,
    ]);
    setStyle(view);
    setName(view.nameAr);
    // A new price is typed the way the model is priced today.
    setMode(view.items.some((i) => i.salePriceGross) ? 'gross' : 'net');
    setOnHand(stock);
  }, [styleId, seeStock]);

  useEffect(() => {
    load().catch((err) => setError(inventoryMessage(err)));
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
      await onChanged();
      setPrice('');
      setSizes('');
      setColors('');
    } catch (err) {
      setError(inventoryMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const typed = latin(price);
  const priceBad = typed !== '' && !PRICE_RE.test(typed);
  const rows: (string | null)[] = style?.colors.length ? style.colors : [null];
  const cols: (string | null)[] = style?.sizes.length ? style.sizes : [null];
  const find = (size: string | null, color: string | null) =>
    style!.items.find((i) => i.size === size && i.color === color);

  return (
    <Dialog
      title={style?.nameAr ?? tr('المقاسات والألوان')}
      onClose={onClose}
      wide
      footer={
        <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!style ? (
        error ? null : (
          <Loading />
        )
      ) : (
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{style.colors.length ? tr('اللون') : ''}</th>
                  {cols.map((s) => (
                    <th key={s ?? ''}>{s ?? ''}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c ?? ''}>
                    <th scope="row">{c ?? ''}</th>
                    {cols.map((s) => {
                      const item = find(s, c);
                      if (!item)
                        return (
                          <td key={s ?? ''}>
                            <span className="t-muted">—</span>
                          </td>
                        );
                      const shown = item.salePriceGross ?? item.salePrice;
                      return (
                        <td key={s ?? ''} style={item.isActive ? undefined : { opacity: 0.55 }}>
                          {onHand ? (
                            <b className="t-num">{formatQty(onHand[item.id] ?? '0')}</b>
                          ) : null}
                          <span className="t-sub t-num">{item.sku}</span>
                          {shown ? (
                            <span className="t-sub t-num">{formatAmount(shown)}</span>
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {manage ? (
            <>
              <form
                className="t-row"
                style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(() =>
                    api(`/v1/inventory/item-styles/${styleId}`, {
                      method: 'PATCH',
                      body: { nameAr: name.trim() },
                    }),
                  );
                }}
              >
                <div style={{ flex: '1 1 160px' }}>
                  <Field
                    label={tr('اسم الموديل بالعربية')}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={120}
                  />
                </div>
                <button
                  type="submit"
                  className="t-btn t-btn-secondary"
                  disabled={busy || !name.trim() || name.trim() === style.nameAr}
                >
                  {tr('تغيير الاسم')}
                </button>
              </form>
              <form
                className="t-row"
                style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!typed || priceBad) return;
                  void run(() =>
                    api(`/v1/inventory/item-styles/${styleId}`, {
                      method: 'PATCH',
                      body: priceBody(typed, mode),
                    }),
                  );
                }}
              >
                <div style={{ flex: '1 1 160px' }}>
                  <Field
                    label={tr('سعر جديد لكل المقاسات والألوان')}
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    inputMode="decimal"
                    dir="ltr"
                    error={priceBad ? tr('رقم موجب بحد أقصى 6 كسور') : null}
                  />
                </div>
                <Segments<PriceMode>
                  label={tr('السعر المكتوب')}
                  value={mode}
                  options={[
                    ['gross', tr('شامل الضريبة')],
                    ['net', tr('قبل الضريبة')],
                  ]}
                  onChange={setMode}
                />
                <button
                  type="submit"
                  className="t-btn t-btn-secondary"
                  disabled={busy || !typed || priceBad}
                >
                  {tr('تحديث السعر')}
                </button>
              </form>
              <form
                className="t-row"
                style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(() =>
                    api(`/v1/inventory/item-styles/${styleId}/variants`, {
                      method: 'POST',
                      body: { sizes: listOf(sizes), colors: listOf(colors) },
                    }),
                  );
                }}
              >
                {style.sizes.length ? (
                  <div style={{ flex: '1 1 160px' }}>
                    <Field
                      label={tr('مقاسات جديدة')}
                      value={sizes}
                      onChange={(e) => setSizes(e.target.value)}
                    />
                  </div>
                ) : null}
                {style.colors.length ? (
                  <div style={{ flex: '1 1 160px' }}>
                    <Field
                      label={tr('ألوان جديدة')}
                      value={colors}
                      onChange={(e) => setColors(e.target.value)}
                    />
                  </div>
                ) : null}
                <button
                  type="submit"
                  className="t-btn t-btn-secondary"
                  disabled={busy || (!listOf(sizes).length && !listOf(colors).length)}
                >
                  {tr('إضافة')}
                </button>
              </form>
            </>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
