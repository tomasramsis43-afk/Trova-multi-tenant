'use client';

import Link from 'next/link';
import { add, div, splitGrossLine } from '@trova/money';
import { useState, type FormEvent } from 'react';
import { ImportLink } from '../../../../components/import/import-link';
import {
  Confirm,
  formatQty,
  latin,
  PRICE_RE,
  QTY_RE,
  TRACKING,
  useLoad,
  type Item,
  inventoryMessage,
} from '../../../../components/inventory/common';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { UnitsDialog } from '../../../../components/inventory/units-dialog';
import { BarcodesDialog } from '../../../../components/inventory/barcodes-dialog';
import { Segments } from '../../../../components/sales/common';
import { api } from '../../../../lib/api';
import { formatAmount } from '../../../../lib/format';
import { journeyOf, pricesWithTax } from '../../../../lib/journey';
import { canCompany, SCREENS, screenTitle } from '../../../../lib/nav';
import { shelfPrice } from '../../../../lib/pos/sale';
import { useSession } from '../../../../lib/session';
import { hasSizes, suits } from '../../../../lib/sector-screens';
import { NewStyleDialog, StyleStockDialog } from '../../../../components/inventory/style-dialogs';
import { MoreRows, useMore } from '../../../../components/paged';
import { tr } from '../../../../lib/i18n';
import { NameList } from '../../../../components/name-list';

interface TaxCode {
  id: string;
  code: string;
  nameAr: string;
  rate: string;
  isActive: boolean;
}

/** Whether the typed price is what the customer pays, or the price before tax. */
type PriceMode = 'gross' | 'net';

/** 40.000000 reads as 40. */
const trimmed = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

const EMPTY = {
  sku: '',
  barcode: '',
  nameAr: '',
  nameEn: '',
  baseUnit: 'قطعة',
  isStocked: true,
  tracking: 'none' as Item['tracking'],
  reorderLevel: '',
  /** As typed, in the chosen mode. */
  salePrice: '',
  priceMode: 'net' as PriceMode,
  saleTaxCodeId: '',
  categoryId: '',
};

export default function ItemsPage() {
  const { access } = useSession();
  const manage = canCompany(access, 'inventory.items.manage');
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const query = new URLSearchParams({ limit: '200' });
  if (q) query.set('q', q);
  const path = `/v1/inventory/items?${query}`;
  const list = useLoad<Item[]>(path);
  const older = useMore(list.data, (offset) => api<Item[]>(`${path}&offset=${offset}`));
  // Needs sales permission and module; without it the price is saved without a tax code.
  const taxes = useLoad<TaxCode[]>('/v1/sales/tax-codes');
  const categories = useLoad<{ id: string; nameAr: string; isActive: boolean }[]>(
    '/v1/inventory/item-categories',
  );
  // A repair centre's tab is its spare parts, so how many are on the shelf is said here too.
  const counted =
    journeyOf(access.company.sector)?.kind === 'service' &&
    canCompany(access, 'inventory.stock.view');
  const stock = useLoad<{ itemId: string; qty: string }[]>(counted ? '/v1/inventory/stock' : null);
  const onHand = new Map<string, string>();
  for (const b of stock.data ?? []) onHand.set(b.itemId, add(onHand.get(b.itemId) ?? '0', b.qty));
  const [dialog, setDialog] = useState<{ edit: Item | null } | null>(null);
  const [form, setForm] = useState(EMPTY);
  /** The last conversion, so switching back gives exactly what was there. */
  const [switched, setSwitched] = useState<{ from: string; to: string; rate: string } | null>(null);
  const currency = access.company.baseCurrency;
  const usualMode: PriceMode = pricesWithTax(access.company.sector) ? 'gross' : 'net';
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toggling, setToggling] = useState<Item | null>(null);
  const [units, setUnits] = useState<Item | null>(null);
  const [barcodes, setBarcodes] = useState<Item | null>(null);
  const [newStyle, setNewStyle] = useState(false);
  const [styleId, setStyleId] = useState<string | null>(null);
  const sized = hasSizes(access.company.sector);

  function open(edit: Item | null) {
    setForm(
      edit
        ? {
            sku: edit.sku,
            barcode: edit.barcode ?? '',
            nameAr: edit.nameAr,
            nameEn: edit.nameEn,
            baseUnit: edit.baseUnit,
            isStocked: edit.isStocked,
            tracking: edit.tracking,
            reorderLevel: edit.reorderLevel ?? '',
            salePrice: edit.salePriceGross ?? edit.salePrice ?? '',
            priceMode: edit.salePriceGross ? 'gross' : edit.salePrice ? 'net' : usualMode,
            saleTaxCodeId: edit.saleTaxCodeId ?? '',
            categoryId: edit.categoryId ?? '',
          }
        : { ...EMPTY, priceMode: usualMode },
    );
    setSwitched(null);
    setDialogError(null);
    setDialog({ edit });
  }

  const price = latin(form.salePrice);
  const reorder = latin(form.reorderLevel);
  const priceBad = price !== '' && !PRICE_RE.test(price);
  const reorderBad = reorder !== '' && !QTY_RE.test(reorder);

  // Undefined while the chosen code's rate is not known (no permission to read the codes).
  const rate = form.saleTaxCodeId
    ? taxes.data?.find((t) => t.id === form.saleTaxCodeId)?.rate
    : '0';
  const priced = price !== '' && !priceBad && rate !== undefined;
  let priceHint: string | undefined;
  if (priced && form.priceMode === 'gross') {
    const { net, tax } = splitGrossLine('1', price, '0', rate, currency);
    priceHint = tr('قبل الضريبة {net} والضريبة {tax}', {
      net: formatAmount(net),
      tax: formatAmount(tax),
    });
  } else if (priced) {
    priceHint = tr('سيدفع العميل {total}', {
      total: formatAmount(shelfPrice({ unitPrice: price, taxRate: rate }, currency)),
    });
  }

  /** Switching keeps what the customer pays: the typed number is converted. */
  function switchMode(mode: PriceMode) {
    if (mode === form.priceMode || rate === undefined) return;
    let next = form.salePrice;
    if (switched && switched.to === form.salePrice && switched.rate === rate) {
      next = switched.from;
    } else if (priced) {
      next =
        mode === 'net'
          ? trimmed(div(price, add('1', div(rate, '100', 5)), 6))
          : trimmed(shelfPrice({ unitPrice: price, taxRate: rate }, currency));
    }
    setSwitched({ from: form.salePrice, to: next, rate });
    setForm({ ...form, priceMode: mode, salePrice: next });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (priceBad || reorderBad) return;
    setBusy(true);
    setDialogError(null);
    const values = {
      barcode: form.barcode.trim() || null,
      nameAr: form.nameAr.trim(),
      // Left empty, the Arabic name stands for both.
      nameEn: form.nameEn.trim() || form.nameAr.trim(),
      reorderLevel: reorder || null,
      saleTaxCodeId: form.saleTaxCodeId || null,
      // Only where the server has categories.
      ...(categories.data ? { categoryId: form.categoryId || null } : {}),
    };
    // One price key only: the server works the other one out.
    const priceBody: Record<string, string | null> = !price
      ? { salePrice: null }
      : form.priceMode === 'gross'
        ? { salePriceGross: price }
        : { salePrice: price };
    try {
      const old = dialog?.edit;
      if (old) {
        // Only what changed: an untouched tax code that was since switched off stays as it is.
        const before: Record<string, unknown> = old as unknown as Record<string, unknown>;
        const oldPrice = old.salePriceGross ?? old.salePrice ?? '';
        const oldMode: PriceMode = old.salePriceGross ? 'gross' : 'net';
        const repriced = price !== oldPrice || (price !== '' && form.priceMode !== oldMode);
        const body = {
          ...Object.fromEntries(
            Object.entries({ ...values, tracking: form.tracking }).filter(
              ([k, v]) => before[k] !== v,
            ),
          ),
          ...(repriced ? priceBody : {}),
        };
        if (Object.keys(body).length) {
          await api(`/v1/inventory/items/${old.id}`, { method: 'PATCH', body });
        }
      } else {
        await api('/v1/inventory/items', {
          method: 'POST',
          body: {
            sku: form.sku.trim(),
            ...values,
            ...priceBody,
            baseUnit: form.baseUnit.trim(),
            isStocked: form.isStocked,
            tracking: form.isStocked ? form.tracking : 'none',
          },
        });
      }
      setDialog(null);
      await list.reload();
    } catch (err) {
      setDialogError(inventoryMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(i: Item) {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/inventory/items/${i.id}`, {
        method: 'PATCH',
        body: { isActive: !i.isActive },
      });
      await list.reload();
    } catch (err) {
      setError(inventoryMessage(err));
    } finally {
      setBusy(false);
      setToggling(null);
    }
  }

  const taxName = new Map((taxes.data ?? []).map((t) => [t.id, t]));
  const rows = older.rows;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            {tr(
              screenTitle(
                SCREENS.find((s) => s.id === 'items')!,
                access,
              ),
            )}
          </h1>
          <p className="t-muted">
            {rows
              ? tr(
                  '{n}{value} صنفًا',
                  { n: rows.length, value: older.hasMore ? '+' : '' },
                  rows.length === 1 ? 'one' : undefined,
                )
              : ' '}
          </p>
        </div>
        <div className="t-row t-push">
          {suits('labels', access) ? (
            <Link className="t-btn t-btn-ghost" href="/inventory/labels">
              {tr('ملصقات الباركود')}
            </Link>
          ) : null}
          {manage ? (
            <>
              <ImportLink kind="items" />
              {sized ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  onClick={() => setNewStyle(true)}
                >
                  {tr('موديل بمقاسات وألوان')}
                </button>
              ) : null}
              <button type="button" className="t-btn t-btn-primary" onClick={() => open(null)}>
                {tr('صنف جديد')}
              </button>
            </>
          ) : null}
        </div>
      </div>
      {(error ?? list.error) ? <Alert tone="bad" title={error ?? list.error!} /> : null}
      <section className="t-panel">
        <form
          className="t-panel-h"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(input.trim());
          }}
        >
          <input
            className="t-input"
            style={{ flex: 1, minWidth: 200 }}
            aria-label={tr('بحث في الأصناف')}
            placeholder={tr('الرمز أو الاسم أو الباركود')}
            value={input}
            maxLength={100}
            onChange={(e) => setInput(e.target.value)}
          />
          <button type="submit" className="t-btn t-btn-secondary">
            {tr('بحث')}
          </button>
        </form>
        {!rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title={q ? tr('لا توجد نتائج') : tr('لا توجد أصناف بعد')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('الرمز')}</th>
                  <th>{tr('الاسم')}</th>
                  <th>{tr('الوحدة')}</th>
                  <th className="n">{tr('سعر البيع')}</th>
                  {stock.data ? <th className="n">{tr('الرصيد')}</th> : null}
                  <th className="n">{tr('حد الطلب')}</th>
                  <th>{tr('الحالة')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.id} style={i.isActive ? undefined : { opacity: 0.55 }}>
                    <td data-label={tr('الرمز')} className="t-num">
                      {i.sku}
                      {i.barcode ? <span className="t-sub t-num">{i.barcode}</span> : null}
                    </td>
                    <td className="c-wide c-title">
                      {i.nameAr}
                      {i.nameEn !== i.nameAr ? <span className="t-sub">{i.nameEn}</span> : null}
                      {i.styleId ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => setStyleId(i.styleId!)}
                        >
                          {tr('المقاسات والألوان')}
                        </button>
                      ) : null}
                    </td>
                    <td data-label={tr('الوحدة')}>{i.baseUnit}</td>
                    <td data-label={tr('سعر البيع')} className="n t-num">
                      {i.salePriceGross || i.salePrice
                        ? formatAmount(i.salePriceGross ?? i.salePrice!)
                        : ''}
                      {i.salePriceGross ? (
                        <span className="t-sub">{tr('شامل الضريبة')}</span>
                      ) : null}
                      {i.saleTaxCodeId && taxName.has(i.saleTaxCodeId) ? (
                        <span className="t-sub">{taxName.get(i.saleTaxCodeId)!.code}</span>
                      ) : null}
                    </td>
                    {stock.data ? (
                      <td data-label={tr('الرصيد')} className="n t-num">
                        {i.isStocked ? formatQty(onHand.get(i.id) ?? '0') : ''}
                      </td>
                    ) : null}
                    <td data-label={tr('حد الطلب')} className="n t-num">
                      {i.reorderLevel ? formatQty(i.reorderLevel) : ''}
                    </td>
                    <td data-label={tr('الحالة')}>
                      <span className={`t-badge ${i.isActive ? 'is-ok' : ''}`}>
                        {i.isActive ? tr('نشط') : tr('موقوف', undefined, 'record')}
                      </span>
                      {!i.isStocked ? (
                        <span className="t-badge">{tr('خدمي')}</span>
                      ) : i.tracking !== 'none' ? (
                        <span className="t-badge is-info">{tr(TRACKING[i.tracking])}</span>
                      ) : null}
                    </td>
                    {manage ? (
                      <td className="c-wide">
                        <div className="t-row">
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => open(i)}
                          >
                            {tr('تعديل')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setUnits(i)}
                          >
                            {tr('الوحدات', undefined, 'units')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setBarcodes(i)}
                          >
                            {tr('الباركود')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setToggling(i)}
                          >
                            {i.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
      {newStyle ? (
        <NewStyleDialog
          taxes={taxes.data ?? undefined}
          categories={categories.data ?? undefined}
          defaultMode={usualMode}
          onDone={list.reload}
          onClose={() => setNewStyle(false)}
        />
      ) : null}
      {styleId ? (
        <StyleStockDialog
          styleId={styleId}
          manage={manage}
          seeStock={canCompany(access, 'inventory.stock.view')}
          onChanged={list.reload}
          onClose={() => setStyleId(null)}
        />
      ) : null}
      {dialog ? (
        <Dialog
          title={dialog.edit ? tr('تعديل صنف') : tr('صنف جديد')}
          onClose={() => setDialog(null)}
          wide
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setDialog(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="item-form"
                className="t-btn t-btn-primary"
                disabled={busy || priceBad || reorderBad}
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          <form id="item-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
            {dialogError ? <Alert tone="bad" title={dialogError} /> : null}
            <Field
              label={tr('رمز الصنف (SKU)')}
              value={form.sku}
              onChange={(e) => setForm({ ...form, sku: e.target.value })}
              disabled={!!dialog.edit}
              required
              pattern="[0-9A-Za-z._\-]{1,40}"
              title={tr('حروف إنجليزية وأرقام و . _ -')}
              dir="ltr"
            />
            <Field
              label={tr('الباركود')}
              value={form.barcode}
              onChange={(e) => setForm({ ...form, barcode: e.target.value })}
              maxLength={64}
              dir="ltr"
            />
            <Field
              label={tr('الاسم بالعربية')}
              value={form.nameAr}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
              required
              maxLength={200}
            />
            <Field
              label={tr('الاسم بالإنجليزية')}
              hint={tr('اختياري')}
              value={form.nameEn}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
              maxLength={200}
              dir="ltr"
            />
            <Field
              label={tr('وحدة الأساس')}
              value={form.baseUnit}
              onChange={(e) => setForm({ ...form, baseUnit: e.target.value })}
              disabled={!!dialog.edit}
              required
              maxLength={20}
            />
            {!dialog.edit ? (
              <label className="t-check">
                <input
                  type="checkbox"
                  checked={form.isStocked}
                  onChange={(e) => setForm({ ...form, isStocked: e.target.checked })}
                />
                {tr('صنف مخزني')}
              </label>
            ) : null}
            {form.isStocked ? (
              <SelectField
                label={tr('التتبع')}
                value={form.tracking}
                onChange={(e) => setForm({ ...form, tracking: e.target.value as Item['tracking'] })}
              >
                {(Object.keys(TRACKING) as Item['tracking'][]).map((t) => (
                  <option key={t} value={t}>
                    {tr(TRACKING[t])}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <div className="t-row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <div style={{ flex: '1 1 180px' }}>
                <Field
                  label={tr('سعر البيع')}
                  hint={priceHint}
                  value={form.salePrice}
                  onChange={(e) => setForm({ ...form, salePrice: e.target.value })}
                  inputMode="decimal"
                  dir="ltr"
                  error={priceBad ? tr('رقم موجب بحد أقصى 6 كسور') : null}
                />
              </div>
              {/* Level with the box, under its label. */}
              <div style={{ marginTop: 22 }}>
                <Segments<PriceMode>
                  label={tr('السعر المكتوب')}
                  value={form.priceMode}
                  options={[
                    ['gross', tr('شامل الضريبة')],
                    ['net', tr('قبل الضريبة')],
                  ]}
                  onChange={switchMode}
                />
              </div>
            </div>
            {taxes.data ? (
              <SelectField
                label={tr('ضريبة البيع')}
                value={form.saleTaxCodeId}
                onChange={(e) => setForm({ ...form, saleTaxCodeId: e.target.value })}
              >
                <option value="">{tr('بدون')}</option>
                {taxes.data
                  .filter((t) => t.isActive || t.id === form.saleTaxCodeId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} {t.nameAr}
                    </option>
                  ))}
              </SelectField>
            ) : null}
            {categories.data ? (
              <SelectField
                label={tr('التصنيف')}
                value={form.categoryId}
                onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
              >
                <option value="">{tr('بدون')}</option>
                {categories.data
                  .filter((c) => c.isActive || c.id === form.categoryId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nameAr}
                    </option>
                  ))}
              </SelectField>
            ) : null}
            <Field
              label={tr('حد إعادة الطلب')}
              value={form.reorderLevel}
              onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })}
              inputMode="decimal"
              dir="ltr"
              error={reorderBad ? tr('رقم موجب بحد أقصى 4 كسور') : null}
            />
          </form>
        </Dialog>
      ) : null}
      {toggling ? (
        <Confirm
          title={toggling.isActive ? tr('إيقاف صنف') : tr('تفعيل صنف')}
          action={toggling.isActive ? tr('إيقاف الصنف') : tr('تفعيل الصنف')}
          danger={toggling.isActive}
          busy={busy}
          onClose={() => setToggling(null)}
          onConfirm={() => void toggle(toggling)}
        >
          {toggling.isActive
            ? tr('لن يظهر «{nameAr}» في المستندات الجديدة.', { nameAr: toggling.nameAr })
            : tr('سيعود «{nameAr}» للاستخدام.', { nameAr: toggling.nameAr })}
        </Confirm>
      ) : null}
      {manage ? (
        <NameList
          title={tr('تصنيفات الأصناف')}
          path="/v1/inventory/item-categories"
          field="nameAr"
          onChange={() => void categories.reload()}
        />
      ) : null}
      {units ? <UnitsDialog item={units} onClose={() => setUnits(null)} /> : null}
      {barcodes ? <BarcodesDialog item={barcodes} onClose={() => setBarcodes(null)} /> : null}
    </>
  );
}
