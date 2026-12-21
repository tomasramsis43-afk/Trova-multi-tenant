'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';
import { Alert, Field, SelectField } from '../ui';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { useSession } from '../../lib/session';
import { Pending, errorText, grid, isPrice, isQty, money, useLoad } from './common';
import type { Invoice, Item, Named, Supplier, TaxCode } from './types';

interface Line {
  key: number;
  itemId: string;
  description: string;
  qty: string;
  unitPrice: string;
  discount: string;
  taxCodeId: string;
  lotCode: string;
  expiryDate: string;
}

let nextKey = 1;
const blank = (): Line => ({
  key: nextKey++,
  itemId: '',
  description: '',
  qty: '1',
  unitPrice: '',
  discount: '',
  taxCodeId: '',
  lotCode: '',
  expiryDate: '',
});

/** The same steps and rounding as the server (purchase-invoice.service build). */
export function lineAmounts(
  l: { qty: string; unitPrice: string; discount: string },
  rate: string,
  currency: string,
): { net: string; tax: string } | null {
  const qty = l.qty.trim();
  const price = l.unitPrice.trim();
  const discount = l.discount.trim() || '0';
  if (!isQty(qty) || !isPrice(price) || !isPrice(discount) || compare(qty, '0') <= 0) return null;
  const gross = sub(mul(qty, price), discount);
  if (compare(gross, '0') < 0) return null;
  const net = roundToCurrency(gross, currency);
  return { net, tax: roundToCurrency(mul(net, div(rate, '100', 5)), currency) };
}

export function InvoiceEditor({
  draft,
  onDone,
  onCancel,
}: {
  draft: Invoice | null;
  onDone: (id: string) => void;
  onCancel: () => void;
}) {
  const currency = useSession().access.company.baseCurrency;
  const lookups = useLoad(async () => {
    const [suppliers, warehouses, items, taxes] = await Promise.all([
      api<Supplier[]>('/v1/purchases/suppliers?limit=200'),
      api<Named[]>('/v1/inventory/warehouses'),
      api<Item[]>('/v1/inventory/items?limit=200'),
      api<TaxCode[]>('/v1/purchases/tax-codes'),
    ]);
    return { suppliers, warehouses, items, taxes };
  });
  const [supplierId, setSupplierId] = useState(draft?.supplierId ?? '');
  const [supplierRef, setSupplierRef] = useState(draft?.supplierRef ?? '');
  const [warehouseId, setWarehouseId] = useState(draft?.warehouseId ?? '');
  const [date, setDate] = useState(draft?.date ?? today());
  const [memo, setMemo] = useState(draft?.memo ?? '');
  const [found, setFound] = useState<Item[]>([]);
  const [lines, setLines] = useState<Line[]>(() =>
    draft
      ? draft.lines.map((l) => ({
          key: nextKey++,
          itemId: l.itemId,
          description: l.description ?? '',
          qty: l.qty,
          unitPrice: l.unitPrice,
          discount: compare(l.discount, '0') > 0 ? l.discount : '',
          taxCodeId: l.taxCodeId,
          lotCode: l.lotCode ?? '',
          expiryDate: l.expiryDate ?? '',
        }))
      : [blank()],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const items = useMemo(() => {
    const all = new Map<string, Item>();
    for (const i of [...(lookups.data?.items ?? []), ...found]) all.set(i.id, i);
    return all;
  }, [lookups.data, found]);

  if (!lookups.data) return <Pending error={lookups.error} retry={lookups.reload} />;
  const { suppliers, warehouses, taxes } = lookups.data;

  const update = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const amounts = lines.map((l) => {
    const tax = taxes.find((t) => t.id === l.taxCodeId);
    return tax ? lineAmounts(l, tax.rate, currency) : null;
  });
  const netTotal = add('0', ...amounts.map((a) => a?.net ?? '0'));
  const taxTotal = add('0', ...amounts.map((a) => a?.tax ?? '0'));
  const total = add(netTotal, taxTotal);
  const valid =
    !!supplierId &&
    !!supplierRef.trim() &&
    !!warehouseId &&
    !!date &&
    lines.every((l, i) => l.itemId && l.taxCodeId && amounts[i]) &&
    compare(total, '0') > 0;

  async function search(q: string) {
    if (!q.trim()) return;
    try {
      const params = new URLSearchParams({ q: q.trim(), limit: '50' });
      const more = await api<Item[]>(`/v1/inventory/items?${params}`);
      setFound((f) => [...f, ...more]);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      supplierId,
      supplierRef: supplierRef.trim(),
      warehouseId,
      date,
      memo: memo.trim() || undefined,
      lines: lines.map((l) => {
        const tracked = items.get(l.itemId)?.tracking !== 'none';
        return {
          itemId: l.itemId,
          description: l.description.trim() || undefined,
          qty: l.qty.trim(),
          unitPrice: l.unitPrice.trim(),
          discount: l.discount.trim() || undefined,
          taxCodeId: l.taxCodeId,
          lotCode: tracked ? l.lotCode.trim() || undefined : undefined,
          expiryDate: tracked ? l.expiryDate || undefined : undefined,
        };
      }),
    };
    try {
      if (draft) {
        await api(`/v1/purchases/invoices/${draft.id}`, { method: 'PUT', body });
        onDone(draft.id);
      } else {
        const r = await api<{ id: string }>('/v1/purchases/invoices', { method: 'POST', body });
        onDone(r.id);
      }
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="t-ph">
        <h1>{draft ? 'تعديل مسودة فاتورة' : 'فاتورة شراء جديدة'}</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-b" style={grid}>
          <SelectField
            label="المورد"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">اختر المورد</option>
            {suppliers
              .filter((s) => s.isActive || s.id === supplierId)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} {s.nameAr}
                </option>
              ))}
          </SelectField>
          <Field
            label="رقم فاتورة المورد"
            value={supplierRef}
            maxLength={80}
            onChange={(e) => setSupplierRef(e.target.value)}
          />
          <SelectField
            label="المستودع"
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
          >
            <option value="">اختر المستودع</option>
            {warehouses
              .filter((w) => w.isActive)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} {w.nameAr}
                </option>
              ))}
          </SelectField>
          <Field
            label="تاريخ الفاتورة"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <Field
            label="البيان"
            value={memo}
            maxLength={500}
            onChange={(e) => setMemo(e.target.value)}
          />
          <Field
            label="بحث عن صنف"
            type="search"
            hint="اضغط Enter لإضافة النتائج إلى قوائم الأصناف"
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void search(e.currentTarget.value);
            }}
          />
        </div>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th style={{ minWidth: 220 }}>الصنف</th>
                <th style={{ minWidth: 90 }}>الكمية</th>
                <th style={{ minWidth: 110 }}>سعر الوحدة</th>
                <th style={{ minWidth: 100 }}>خصم السطر</th>
                <th style={{ minWidth: 140 }}>الضريبة</th>
                <th className="n">الصافي</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const n = i + 1;
                const tracking = items.get(l.itemId)?.tracking;
                const amount = amounts[i];
                return (
                  <tr key={l.key}>
                    <td>
                      <select
                        className="t-select"
                        aria-label={`الصنف، السطر ${n}`}
                        value={l.itemId}
                        onChange={(e) => update(l.key, { itemId: e.target.value })}
                      >
                        <option value="">اختر صنفًا</option>
                        {[...items.values()]
                          .filter((x) => x.isActive || x.id === l.itemId)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.sku} {x.nameAr}
                            </option>
                          ))}
                      </select>
                      <input
                        className="t-input"
                        aria-label={`وصف السطر ${n}`}
                        placeholder="وصف (اختياري)"
                        maxLength={500}
                        value={l.description}
                        onChange={(e) => update(l.key, { description: e.target.value })}
                      />
                      {tracking && tracking !== 'none' ? (
                        <div className="t-row">
                          <input
                            className="t-input"
                            aria-label={`رقم التشغيلة، السطر ${n}`}
                            placeholder={tracking === 'serial' ? 'الرقم التسلسلي' : 'رقم التشغيلة'}
                            maxLength={80}
                            value={l.lotCode}
                            onChange={(e) => update(l.key, { lotCode: e.target.value })}
                          />
                          <input
                            type="date"
                            className="t-input"
                            aria-label={`تاريخ الانتهاء، السطر ${n}`}
                            value={l.expiryDate}
                            onChange={(e) => update(l.key, { expiryDate: e.target.value })}
                          />
                        </div>
                      ) : null}
                    </td>
                    {(
                      [
                        ['qty', 'الكمية'],
                        ['unitPrice', 'سعر الوحدة'],
                        ['discount', 'الخصم'],
                      ] as const
                    ).map(([field, text]) => (
                      <td key={field}>
                        <input
                          className="t-input t-num"
                          inputMode="decimal"
                          dir="ltr"
                          aria-label={`${text}، السطر ${n}`}
                          value={l[field]}
                          onChange={(e) => update(l.key, { [field]: e.target.value })}
                        />
                      </td>
                    ))}
                    <td>
                      <select
                        className="t-select"
                        aria-label={`الضريبة، السطر ${n}`}
                        value={l.taxCodeId}
                        onChange={(e) => update(l.key, { taxCodeId: e.target.value })}
                      >
                        <option value="">اختر</option>
                        {taxes
                          .filter((t) => t.isActive || t.id === l.taxCodeId)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.nameAr} ({t.rate}%)
                            </option>
                          ))}
                      </select>
                    </td>
                    <td className="n t-num">{amount ? money(amount.net, currency) : ''}</td>
                    <td>
                      {lines.length > 1 ? (
                        <button
                          type="button"
                          className="t-btn t-btn-icon t-btn-ghost"
                          aria-label={`حذف السطر ${n}`}
                          onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                        >
                          ×
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="t-panel-b">
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            disabled={lines.length >= 500}
            onClick={() => setLines((ls) => [...ls, blank()])}
          >
            إضافة سطر
          </button>
          <p role="status">
            الصافي <span className="t-num">{money(netTotal, currency)}</span> · الضريبة{' '}
            <span className="t-num">{money(taxTotal, currency)}</span> · الإجمالي{' '}
            <b className="t-num">{money(total, currency)}</b>
          </p>
        </div>
        <div className="t-panel-f">
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            حفظ كمسودة
          </button>
          <button type="button" className="t-btn t-btn-ghost" onClick={onCancel} disabled={busy}>
            إلغاء
          </button>
        </div>
      </section>
    </form>
  );
}
