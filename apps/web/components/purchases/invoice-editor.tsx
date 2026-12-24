'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  add,
  compare,
  CURRENCY_DECIMALS,
  div,
  mul,
  round,
  roundToCurrency,
  sub,
} from '@trova/money';
import { Alert, Field, SelectField } from '../ui';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { today } from '../../lib/ledger';
import { PURCHASES_ERRORS } from '../../lib/messages/purchases';
import { useSession } from '../../lib/session';
import { qtyText } from '../sales/common';
import { canPickProject, type ProjectRef } from '../projects/data';
import { ProjectSelect } from '../projects/project-select';
import { canCompany } from '../../lib/nav';
import { QuickSupplier } from './quick-supplier';
import { isRate, rateDoubt, toBase } from './fx';
import { Pending, errorText, grid, isPrice, isQty, money, useLoad } from './common';
import type { Billable, Invoice, Item, Named, Order, Pack, Supplier, TaxCode } from './types';
import { tr } from '../../lib/i18n';

interface Line {
  key: number;
  itemId: string;
  description: string;
  qty: string;
  unitPrice: string;
  discount: string;
  taxCodeId: string;
  /** The tax was filled from the item, not picked: another item brings its own. */
  autoTax?: boolean;
  lotCode: string;
  expiryDate: string;
  /** Another unit of the item; empty for the base unit. qty and unitPrice are in this unit. */
  unit: string;
  factor: string;
  /** The price came from a saved document: it is converted when the unit is changed. */
  saved?: { unitPrice: string; factor: string };
  /** Set when the line bills an order: its item is fixed. */
  orderLineId: string | null;
  receiptLineId: string | null;
  itemLabel: string;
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
  unit: '',
  factor: '',
  orderLineId: null,
  receiptLineId: null,
  itemLabel: '',
});

/** A line a new document starts with. */
export interface PrefillLine {
  itemId: string;
  qty: string;
  taxCodeId: string;
  itemLabel: string;
}

/** A saved or billable line as the editor holds it: in the pack it was written in, if any. */
function typed(l: { qty: string; unitPrice: string; pack?: Pack | null }) {
  return {
    qty: l.pack?.qty ?? l.qty,
    unitPrice: l.pack?.unitPrice ?? l.unitPrice,
    unit: l.pack?.unit ?? '',
    factor: l.pack?.factor ?? '',
    saved: { unitPrice: l.pack?.unitPrice ?? l.unitPrice, factor: l.pack?.factor ?? '' },
  };
}

/** The server takes a base quantity of at most four decimals, and never rounds it. */
const exactInBase = (l: Line) => {
  const qty = l.qty.trim();
  if (!l.factor || !isQty(qty)) return true;
  return compare(round(mul(qty, l.factor), 4), mul(qty, l.factor)) === 0;
};

const unitKey = (unit: string, factor: string) => (unit ? `${factor}|${unit}` : '');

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

/** One editor for a direct invoice, an invoice that bills an order, and a purchase order. */
export function InvoiceEditor({
  kind = 'invoice',
  draft,
  billing = null,
  newProjectId = null,
  prefill,
  prefillWarehouseId,
  onDone,
  onCancel,
}: {
  kind?: 'invoice' | 'order';
  draft: Invoice | Order | null;
  /** Starts a new invoice from what this order received. */
  billing?: Billable | null;
  /** ?project= on a new document. */
  newProjectId?: string | null;
  prefill?: PrefillLine[];
  prefillWarehouseId?: string;
  onDone: (id: string) => void;
  onCancel: () => void;
}) {
  const { access } = useSession();
  const base = access.company.baseCurrency;
  const ordering = kind === 'order';
  const orderId = billing?.orderId ?? (draft && 'orderId' in draft ? draft.orderId : null);
  const path = ordering ? '/v1/purchases/orders' : '/v1/purchases/invoices';
  const lookups = useLoad(async () => {
    const [suppliers, warehouses, items, taxes] = await Promise.all([
      api<Supplier[]>('/v1/purchases/suppliers?limit=200'),
      api<Named[]>('/v1/inventory/warehouses'),
      api<Item[]>('/v1/inventory/items?limit=200'),
      api<TaxCode[]>('/v1/purchases/tax-codes'),
    ]);
    return { suppliers, warehouses, items, taxes };
  });
  const [supplierId, setSupplierId] = useState(draft?.supplierId ?? billing?.supplierId ?? '');
  const [supplierRef, setSupplierRef] = useState(
    draft && 'supplierRef' in draft ? draft.supplierRef : '',
  );
  const [warehouseId, setWarehouseId] = useState(
    draft?.warehouseId ?? billing?.warehouseId ?? prefillWarehouseId ?? '',
  );
  const [date, setDate] = useState(draft?.date ?? today());
  const [expectedDate, setExpectedDate] = useState(
    draft && 'expectedDate' in draft ? (draft.expectedDate ?? '') : '',
  );
  const [memo, setMemo] = useState(draft?.memo ?? '');
  /** Null: never had one and none was picked, so nothing is said about it. */
  const [projectId, setProjectId] = useState<string | null>(
    draft ? (draft.projectId ?? '') : newProjectId,
  );
  const [project, setProject] = useState<ProjectRef | null>(draft?.project ?? null);
  // The currency of the saved draft; empty for the company's own.
  const [switched, setSwitched] = useState(false);
  const was = (!ordering && draft && 'currency' in draft && draft.currency) || '';
  const [foreign, setForeign] = useState(was);
  /** Null until typed: the last recorded rate is shown, and follows the date. */
  const [typedRate, setTypedRate] = useState<string | null>(
    was && draft && 'fxRate' in draft ? (draft.fxRate ?? null) : null,
  );
  const [recorded, setRecorded] = useState<{
    of: string;
    rate: string | null;
    rateDate: string | null;
  } | null>(null);
  const asked = foreign ? `${foreign}|${date}` : '';
  useEffect(() => {
    if (!asked) return;
    let stop = false;
    const [code, day] = asked.split('|');
    const params = new URLSearchParams({ currency: code!, ...(day ? { date: day } : {}) });
    api<{ rate: string | null; rateDate: string | null }>(
      `/v1/accounting/fx-rates/latest?${params}`,
    ).then(
      (r) => !stop && setRecorded({ of: asked, rate: r.rate, rateDate: r.rateDate }),
      // No prefill and no comparison: the rate is typed by hand.
      () => undefined,
    );
    return () => {
      stop = true;
    };
  }, [asked]);
  const latest = recorded?.of === asked ? recorded : null;
  const rate = typedRate ?? latest?.rate ?? '';
  const fxRate = rate.trim();
  const rateOk = isRate(fxRate);
  const doubt = foreign && rateOk && latest?.rate ? rateDoubt(fxRate, latest.rate) : null;
  /** What prices are typed in. */
  const currency = foreign || base;
  const picks = canPickProject(access);
  // A new invoice for an order starts on the order's project.
  const billed = !draft && billing && picks ? billing.orderId : null;
  useEffect(() => {
    if (!billed) return;
    let stop = false;
    api<Order>(`/v1/purchases/orders/${billed}`).then(
      (o) => {
        if (stop || !o.projectId) return;
        setProject(o.project ?? null);
        setProjectId((v) => v ?? o.projectId!);
      },
      // Not allowed to read the order: the server still copies its project.
      () => undefined,
    );
    return () => {
      stop = true;
    };
  }, [billed]);
  const [found, setFound] = useState<Item[]>([]);
  const [lines, setLines] = useState<Line[]>(() => {
    if (billing) {
      return billing.lines.map((l) => ({
        ...blank(),
        itemId: l.itemId,
        description: l.description ?? '',
        ...typed(l),
        discount: compare(l.discount, '0') > 0 ? l.discount : '',
        taxCodeId: l.taxCodeId,
        lotCode: l.lotCode ?? '',
        orderLineId: l.orderLineId,
        receiptLineId: l.receiptLineId,
        itemLabel: `${l.sku} ${l.itemName}`,
      }));
    }
    return draft
      ? draft.lines.map((l) => ({
          ...blank(),
          itemId: l.itemId,
          description: l.description ?? '',
          ...typed(l),
          // A foreign draft is edited in its own prices, not their converted values.
          ...(was && 'fxUnitPrice' in l && l.fxUnitPrice
            ? { unitPrice: l.fxUnitPrice, saved: undefined }
            : {}),
          discount: (() => {
            const d = (was && 'fxDiscount' in l && l.fxDiscount) || l.discount;
            return compare(d, '0') > 0 ? d : '';
          })(),
          taxCodeId: l.taxCodeId,
          ...('lotCode' in l
            ? {
                lotCode: l.lotCode ?? '',
                expiryDate: l.expiryDate ?? '',
                orderLineId: l.orderLineId,
                receiptLineId: l.receiptLineId,
              }
            : { itemLabel: `${l.sku} ${l.itemName}` }),
        }))
      : prefill?.length
        ? prefill.map((p) => ({ ...blank(), ...p, autoTax: Boolean(p.taxCodeId) }))
        : [blank()];
  });
  const [adding, setAdding] = useState(false);
  /** Made here, so not in the list loaded with the page. */
  const [added, setAdded] = useState<Supplier[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const items = useMemo(() => {
    const all = new Map<string, Item>();
    for (const i of [...(lookups.data?.items ?? []), ...found]) all.set(i.id, i);
    return all;
  }, [lookups.data, found]);

  // One active item (a new contractor's «أعمال وخدمات»): nothing to choose.
  const activeItems = lookups.data?.items.filter((i) => i.isActive) ?? [];
  const onlyItem = activeItems.length === 1 ? activeItems[0]! : null;
  const fresh = (): Line => {
    if (!onlyItem) return blank();
    const code = onlyItem.saleTaxCodeId;
    const fill = !foreign && lookups.data!.taxes.some((t) => t.id === code && t.isActive);
    return {
      ...blank(),
      itemId: onlyItem.id,
      ...(fill ? { taxCodeId: code!, autoTax: true } : {}),
    };
  };
  useEffect(() => {
    if (draft || billing || !onlyItem) return;
    setLines((ls) =>
      ls.length === 1 && !ls[0]!.itemId && !ls[0]!.unitPrice
        ? [{ ...fresh(), key: ls[0]!.key }]
        : ls,
    );
  }, [lookups.data]);

  if (!lookups.data) return <Pending error={lookups.error} retry={lookups.reload} />;
  const { suppliers, warehouses, taxes } = lookups.data;

  // One store: nothing to choose.
  const active = warehouses.filter((w) => w.isActive);
  const warehouse = warehouseId || (active.length === 1 ? active[0]!.id : '');
  const update = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const amounts = lines.map((l) => {
    const tax = taxes.find((t) => t.id === l.taxCodeId);
    return tax ? lineAmounts(l, tax.rate, currency) : null;
  });
  const netTotal = add('0', ...amounts.map((a) => a?.net ?? '0'));
  const taxTotal = add('0', ...amounts.map((a) => a?.tax ?? '0'));
  const total = add(netTotal, taxTotal);
  // Converted line by line, as the server does.
  const inBaseTotal = (pick: (a: { net: string; tax: string }) => string) =>
    add('0', ...amounts.map((a) => (a && rateOk ? toBase(pick(a), fxRate, base) : '0')));
  const baseNet = inBaseTotal((a) => a.net);
  const baseTax = inBaseTotal((a) => a.tax);
  const exact = lines.every(exactInBase);
  const valid =
    !!supplierId &&
    (ordering || !!supplierRef.trim()) &&
    !!warehouse &&
    !!date &&
    lines.length > 0 &&
    lines.every((l, i) => l.itemId && l.taxCodeId && amounts[i]) &&
    compare(total, '0') > 0 &&
    (!foreign || rateOk) &&
    exact;
  // Why «حفظ» is off, one thing at a time.
  const missing = !supplierId
    ? tr('اختر المورد.')
    : !ordering && !supplierRef.trim()
      ? tr('اكتب رقم فاتورة المورد.')
      : !warehouse
        ? tr('اختر المستودع.')
        : !date
          ? tr('اختر تاريخ الفاتورة.')
          : foreign && !rateOk
            ? tr('اكتب سعر الصرف.')
            : lines.some((l) => !l.itemId)
              ? tr('اختر الصنف في كل سطر.')
              : lines.some((l) => !l.taxCodeId)
                ? tr('اختر الضريبة في كل سطر.')
                : amounts.some((a) => !a) || compare(total, '0') <= 0
                  ? tr('اكتب الكمية وسعر الوحدة.')
                  : null;

  function pickCurrency(code: string) {
    setForeign(code);
    // Figures typed in one currency are not converted to another: say so.
    setSwitched(lines.some((l) => l.unitPrice.trim() !== '' || l.discount.trim() !== ''));
    setTypedRate(code && code === was && draft && 'fxRate' in draft ? draft.fxRate! : null);
    // The local tax filled in by itself is rarely the one on a foreign invoice.
    if (code) {
      setLines((ls) => ls.map((l) => (l.autoTax ? { ...l, taxCodeId: '', autoTax: false } : l)));
    }
    // A foreign invoice is written in the base unit: a price per carton means nothing there.
    if (code) {
      setLines((ls) =>
        ls.map((l) =>
          l.unit ? { ...l, unit: '', factor: '', unitPrice: '', saved: undefined } : l,
        ),
      );
    }
  }

  /** A saved price follows the unit; one typed now stays as typed. */
  function pickUnit(l: Line, key: string) {
    const cut = key.indexOf('|');
    const unit = cut < 0 ? '' : key.slice(cut + 1);
    const factor = cut < 0 ? '' : key.slice(0, cut);
    update(l.key, {
      unit,
      factor,
      // Always from the saved price: converting a rounded one again would drift.
      ...(l.saved
        ? {
            unitPrice: qtyText(
              div(mul(l.saved.unitPrice, factor || '1'), l.saved.factor || '1', 6),
            ),
          }
        : {}),
    });
  }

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
      // Without the right to pick, the server keeps the link it has.
      ...(picks && projectId !== null ? { projectId: projectId || null } : {}),
      ...(ordering
        ? { expectedDate: expectedDate || undefined }
        : { supplierRef: supplierRef.trim(), orderId: orderId ?? undefined }),
      warehouseId: warehouse,
      date,
      // Null turns a saved foreign draft back into one in the company's currency.
      ...(foreign ? { currency: foreign, fxRate } : was ? { currency: null } : {}),
      memo: memo.trim() || undefined,
      lines: lines.map((l) => {
        const tracked = !ordering && !l.receiptLineId && items.get(l.itemId)?.tracking !== 'none';
        return {
          itemId: l.itemId,
          description: l.description.trim() || undefined,
          ...(l.unit
            ? {
                pack: {
                  unit: l.unit,
                  factor: l.factor,
                  qty: l.qty.trim(),
                  unitPrice: l.unitPrice.trim(),
                },
              }
            : { qty: l.qty.trim(), unitPrice: l.unitPrice.trim() }),
          discount: l.discount.trim() || undefined,
          taxCodeId: l.taxCodeId,
          lotCode: tracked ? l.lotCode.trim() || undefined : undefined,
          expiryDate: tracked ? l.expiryDate || undefined : undefined,
          receiptLineId: l.receiptLineId ?? undefined,
          orderLineId: l.receiptLineId ? undefined : (l.orderLineId ?? undefined),
        };
      }),
    };
    try {
      if (draft) {
        await api(`${path}/${draft.id}`, { method: 'PUT', body });
        onDone(draft.id);
      } else {
        const r = await api<{ id: string }>(path, { method: 'POST', body });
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
        <h1>
          {ordering
            ? draft
              ? tr('تعديل مسودة أمر شراء')
              : tr('أمر شراء جديد')
            : draft
              ? tr('تعديل مسودة فاتورة')
              : billing
                ? tr('فاتورة على أمر الشراء {number}', { number: billing.number })
                : tr('فاتورة شراء جديدة')}
        </h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {switched ? (
        <Alert
          tone="warn"
          title={tr('غيّرت عملة الفاتورة: الأسعار والخصومات المكتوبة لم تُحوَّل، راجعها قبل الحفظ.')}
        />
      ) : null}
      {orderId ? (
        <Alert
          tone="info"
          title={tr(
            'بضاعة هذه الفاتورة دخلت المخزون بسندات الاستلام. أي فرق عن سعر الأمر يُرحَّل على حساب مصروف المشتريات.',
          )}
        />
      ) : null}
      <section className="t-panel">
        <div className="t-panel-b" style={grid}>
          <SelectField
            label={tr('المورد')}
            value={supplierId}
            disabled={!!orderId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">{tr('اختر المورد')}</option>
            {[...suppliers, ...added]
              .filter((s) => s.isActive || s.id === supplierId)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} {s.nameAr}
                </option>
              ))}
          </SelectField>
          {orderId || !canCompany(access, 'purchases.suppliers.manage') ? null : adding ? (
            <div style={{ gridColumn: '1 / -1' }}>
              <QuickSupplier
                onCreated={(s) => {
                  setAdded((a) => [...a, s]);
                  setSupplierId(s.id);
                  setAdding(false);
                }}
                onCancel={() => setAdding(false)}
              />
            </div>
          ) : (
            <div>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setAdding(true)}>
                {tr('مورد جديد')}
              </button>
            </div>
          )}
          {ordering ? null : (
            <Field
              label={tr('رقم فاتورة المورد')}
              value={supplierRef}
              maxLength={80}
              onChange={(e) => setSupplierRef(e.target.value)}
            />
          )}
          <SelectField
            label={tr('المستودع')}
            value={warehouse}
            disabled={!!orderId}
            onChange={(e) => setWarehouseId(e.target.value)}
          >
            <option value="">{tr('اختر المستودع')}</option>
            {warehouses
              .filter((w) => w.isActive)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} {w.nameAr}
                </option>
              ))}
          </SelectField>
          <Field
            label={ordering ? tr('تاريخ الأمر') : tr('تاريخ الفاتورة')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          {ordering || orderId ? null : (
            <SelectField
              label={tr('عملة الفاتورة')}
              value={foreign}
              onChange={(e) => pickCurrency(e.target.value)}
            >
              <option value="">
                {base} {tr('(عملة الشركة)')}
              </option>
              {Object.keys(CURRENCY_DECIMALS)
                .filter((c) => c !== base)
                .map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
            </SelectField>
          )}
          {foreign ? (
            <Field
              label={tr('سعر الصرف')}
              inputMode="decimal"
              dir="ltr"
              hint={
                latest?.rate
                  ? tr('كم يساوي 1 {foreign} بعملة {base}. آخر سعر مسجل {rate} بتاريخ {date}', {
                      foreign,
                      base,
                      rate: latest.rate,
                      date: formatDate(latest.rateDate!),
                    })
                  : tr('كم يساوي 1 {foreign} بعملة {base}', { foreign, base })
              }
              error={fxRate && !rateOk ? tr('سعر غير صحيح') : null}
              value={rate}
              onChange={(e) => setTypedRate(e.target.value)}
            />
          ) : null}
          {ordering ? (
            <Field
              label={tr('التسليم المتوقع (اختياري)')}
              type="date"
              min={date}
              value={expectedDate}
              onChange={(e) => setExpectedDate(e.target.value)}
            />
          ) : null}
          <ProjectSelect value={projectId ?? ''} current={project} onChange={setProjectId} />
          <Field
            label={tr('البيان')}
            value={memo}
            maxLength={500}
            onChange={(e) => setMemo(e.target.value)}
          />
          <Field
            label={tr('بحث عن صنف')}
            type="search"
            hint={tr('اضغط Enter لإضافة النتائج إلى قوائم الأصناف')}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void search(e.currentTarget.value);
            }}
          />
        </div>
        {doubt ? (
          <div className="t-panel-b">
            <Alert
              tone="warn"
              title={
                doubt === 'inverted'
                  ? tr(
                      'يبدو أن السعر معكوس: المطلوب كم يساوي 1 {foreign} بعملة {base}، وآخر سعر مسجل {rate}.',
                      { foreign, base, rate: latest!.rate ?? '' },
                    )
                  : tr('السعر بعيد عن آخر سعر مسجل ({rate}). راجعه قبل الحفظ.', {
                      rate: latest!.rate ?? '',
                    })
              }
            />
          </div>
        ) : null}
        <div className="t-tablewrap">
          <table className="t-table t-edit-lines">
            <thead>
              <tr>
                <th style={{ minWidth: 220 }}>{tr('الصنف')}</th>
                <th style={{ minWidth: 90 }}>{tr('الكمية')}</th>
                <th style={{ minWidth: 110 }}>{tr('سعر الوحدة')}</th>
                <th style={{ minWidth: 100 }}>{tr('خصم السطر')}</th>
                <th style={{ minWidth: 140 }}>{tr('الضريبة')}</th>
                <th className="n">{tr('الصافي')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const n = i + 1;
                const item = items.get(l.itemId);
                const tracking = item?.tracking;
                const amount = amounts[i];
                const units = item && tracking !== 'serial' && !foreign ? (item.units ?? []) : [];
                const options = units.map((u) => unitKey(u.unit, u.factor));
                const chosen = unitKey(l.unit, l.factor);
                return (
                  <tr key={l.key}>
                    <td className="c-wide">
                      <select
                        className="t-select"
                        aria-label={tr('الصنف، السطر {n}', { n })}
                        value={l.itemId}
                        disabled={!!l.orderLineId}
                        onChange={(e) => {
                          // The tax the item is sold with, unless one was picked already.
                          const code = items.get(e.target.value)?.saleTaxCodeId;
                          // Not on a foreign invoice: the local tax is rarely the one there.
                          const fill = !foreign && taxes.some((t) => t.id === code && t.isActive);
                          // The unit and a saved price belonged to the item before.
                          update(l.key, {
                            itemId: e.target.value,
                            unit: '',
                            factor: '',
                            saved: undefined,
                            ...(l.unit ? { unitPrice: '' } : {}),
                            ...(!l.taxCodeId || l.autoTax
                              ? { taxCodeId: fill ? code! : '', autoTax: fill }
                              : {}),
                          });
                        }}
                      >
                        <option value="">{tr('اختر صنفًا')}</option>
                        {l.itemId && !items.has(l.itemId) ? (
                          <option value={l.itemId}>{l.itemLabel || l.itemId}</option>
                        ) : null}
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
                        aria-label={tr('وصف السطر {n}', { n })}
                        placeholder={tr('وصف (اختياري)')}
                        maxLength={500}
                        value={l.description}
                        onChange={(e) => update(l.key, { description: e.target.value })}
                      />
                      {l.receiptLineId ? (
                        l.lotCode ? (
                          <span className="t-sub t-num">{l.lotCode}</span>
                        ) : null
                      ) : !ordering && tracking && tracking !== 'none' ? (
                        <div className="t-row">
                          <input
                            className="t-input"
                            aria-label={tr('رقم التشغيلة، السطر {n}', { n })}
                            placeholder={
                              tracking === 'serial' ? tr('الرقم التسلسلي') : tr('رقم التشغيلة')
                            }
                            maxLength={80}
                            value={l.lotCode}
                            onChange={(e) => update(l.key, { lotCode: e.target.value })}
                          />
                          <input
                            type="date"
                            className="t-input"
                            aria-label={tr('تاريخ الانتهاء، السطر {n}', { n })}
                            value={l.expiryDate}
                            onChange={(e) => update(l.key, { expiryDate: e.target.value })}
                          />
                        </div>
                      ) : null}
                    </td>
                    {(
                      [
                        ['qty', tr('الكمية')],
                        ['unitPrice', tr('سعر الوحدة')],
                        ['discount', tr('الخصم')],
                      ] as const
                    ).map(([field, text]) => (
                      <td key={field} data-label={text}>
                        <div className={field === 'qty' ? 't-row' : undefined}>
                          <input
                            className="t-input t-num"
                            inputMode="decimal"
                            dir="ltr"
                            aria-label={tr('{text}، السطر {n}', { text, n })}
                            value={l[field]}
                            onChange={(e) =>
                              update(l.key, {
                                [field]: e.target.value,
                                ...(field === 'unitPrice' ? { saved: undefined } : {}),
                              })
                            }
                          />
                          {field === 'qty' && (units.length || l.unit) ? (
                            <select
                              className="t-select"
                              aria-label={tr('الوحدة، السطر {n}', { n })}
                              // An ordered or received quantity is in that document's unit.
                              disabled={!!(l.orderLineId || l.receiptLineId)}
                              value={chosen}
                              onChange={(e) => pickUnit(l, e.target.value)}
                            >
                              <option value="">{item?.baseUnit ?? tr('الوحدة الأساسية')}</option>
                              {/* A saved line keeps its factor, also after the item's changed. */}
                              {chosen && !options.includes(chosen) ? (
                                <option value={chosen}>
                                  {l.unit} ({l.factor})
                                </option>
                              ) : null}
                              {units.map((u) => (
                                <option key={u.unit} value={unitKey(u.unit, u.factor)}>
                                  {u.unit} ({u.factor})
                                </option>
                              ))}
                            </select>
                          ) : null}
                        </div>
                      </td>
                    ))}
                    <td data-label={tr('الضريبة')}>
                      <select
                        className="t-select"
                        aria-label={tr('الضريبة، السطر {n}', { n })}
                        value={l.taxCodeId}
                        onChange={(e) =>
                          update(l.key, { taxCodeId: e.target.value, autoTax: false })
                        }
                      >
                        <option value="">{tr('اختر')}</option>
                        {taxes
                          .filter((t) => t.isActive || t.id === l.taxCodeId)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.nameAr} ({t.rate}%)
                            </option>
                          ))}
                      </select>
                    </td>
                    <td className="n t-num" data-label={tr('الصافي')}>
                      {amount ? money(amount.net, currency) : ''}
                    </td>
                    <td>
                      {lines.length > 1 ? (
                        <button
                          type="button"
                          className="t-btn t-btn-icon t-btn-ghost"
                          aria-label={tr('حذف السطر {n}', { n })}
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
            onClick={() => setLines((ls) => [...ls, fresh()])}
          >
            {tr('إضافة سطر')}
          </button>
          {exact ? null : <Alert tone="bad" title={tr(PURCHASES_ERRORS.UNIT_QTY_INEXACT!)} />}
          <p role="status">
            {tr('الصافي')} <span className="t-num">{money(netTotal, currency)}</span>{' '}
            {tr('· الضريبة')} <span className="t-num">{money(taxTotal, currency)}</span>{' '}
            {tr('· الإجمالي')} <b className="t-num">{money(total, currency)}</b>
            {foreign ? ` ${foreign}` : ''}
          </p>
          {foreign && rateOk ? (
            <p className="t-muted">
              {tr('بعملة الشركة (')}
              {base}
              {tr('): الصافي')} <span className="t-num">{money(baseNet, base)}</span>{' '}
              {tr('· الضريبة')} <span className="t-num">{money(baseTax, base)}</span>{' '}
              {tr('· الإجمالي')} <b className="t-num">{money(add(baseNet, baseTax), base)}</b>
            </p>
          ) : null}
          {!valid && missing ? <p className="t-muted">{missing}</p> : null}
        </div>
        <div className="t-panel-f">
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            {tr('حفظ كمسودة')}
          </button>
          <button type="button" className="t-btn t-btn-ghost" onClick={onCancel} disabled={busy}>
            {tr('إلغاء')}
          </button>
        </div>
      </section>
    </form>
  );
}
