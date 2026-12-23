'use client';

import Link from 'next/link';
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
import { api } from '../../../../lib/api';
import { formatAmount } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';

interface TaxCode {
  id: string;
  code: string;
  nameAr: string;
  isActive: boolean;
}

const EMPTY = {
  sku: '',
  barcode: '',
  nameAr: '',
  nameEn: '',
  baseUnit: 'قطعة',
  isStocked: true,
  tracking: 'none' as Item['tracking'],
  reorderLevel: '',
  salePrice: '',
  saleTaxCodeId: '',
};

export default function ItemsPage() {
  const { access } = useSession();
  const manage = can(access, 'inventory.items.manage');
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const query = new URLSearchParams({ limit: '200' });
  if (q) query.set('q', q);
  const path = `/v1/inventory/items?${query}`;
  const list = useLoad<Item[]>(path);
  const older = useMore(list.data, (offset) => api<Item[]>(`${path}&offset=${offset}`));
  // Needs sales permission and module; without it the price is saved without a tax code.
  const taxes = useLoad<TaxCode[]>('/v1/sales/tax-codes');
  const [dialog, setDialog] = useState<{ edit: Item | null } | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toggling, setToggling] = useState<Item | null>(null);
  const [units, setUnits] = useState<Item | null>(null);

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
            salePrice: edit.salePrice ?? '',
            saleTaxCodeId: edit.saleTaxCodeId ?? '',
          }
        : EMPTY,
    );
    setDialogError(null);
    setDialog({ edit });
  }

  const price = latin(form.salePrice);
  const reorder = latin(form.reorderLevel);
  const priceBad = price !== '' && !PRICE_RE.test(price);
  const reorderBad = reorder !== '' && !QTY_RE.test(reorder);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (priceBad || reorderBad) return;
    setBusy(true);
    setDialogError(null);
    const values = {
      barcode: form.barcode.trim() || null,
      nameAr: form.nameAr.trim(),
      nameEn: form.nameEn.trim(),
      reorderLevel: reorder || null,
      salePrice: price || null,
      saleTaxCodeId: form.saleTaxCodeId || null,
    };
    try {
      const old = dialog?.edit;
      if (old) {
        // Only what changed: an untouched tax code that was since switched off stays as it is.
        const before: Record<string, unknown> = old as unknown as Record<string, unknown>;
        const body = Object.fromEntries(
          Object.entries({ ...values, tracking: form.tracking }).filter(
            ([k, v]) => before[k] !== v,
          ),
        );
        if (Object.keys(body).length) {
          await api(`/v1/inventory/items/${old.id}`, { method: 'PATCH', body });
        }
      } else {
        await api('/v1/inventory/items', {
          method: 'POST',
          body: {
            sku: form.sku.trim(),
            ...values,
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
          <h1>الأصناف</h1>
          <p className="t-muted">{rows ? `${rows.length}${older.hasMore ? '+' : ''} صنفًا` : ' '}</p>
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-ghost" href="/inventory/labels">
            ملصقات الباركود
          </Link>
          {manage ? (
            <>
              <ImportLink kind="items" />
              <button type="button" className="t-btn t-btn-primary" onClick={() => open(null)}>
                صنف جديد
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
            aria-label="بحث في الأصناف"
            placeholder="الرمز أو الاسم أو الباركود"
            value={input}
            maxLength={100}
            onChange={(e) => setInput(e.target.value)}
          />
          <button type="submit" className="t-btn t-btn-secondary">
            بحث
          </button>
        </form>
        {!rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title={q ? 'لا توجد نتائج' : 'لا توجد أصناف بعد'} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرمز</th>
                  <th>الاسم</th>
                  <th>الوحدة</th>
                  <th className="n">سعر البيع</th>
                  <th className="n">حد الطلب</th>
                  <th>الحالة</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.id} style={i.isActive ? undefined : { opacity: 0.55 }}>
                    <td className="t-num">
                      {i.sku}
                      {i.barcode ? <span className="t-sub t-num">{i.barcode}</span> : null}
                    </td>
                    <td>
                      {i.nameAr}
                      <span className="t-sub">{i.nameEn}</span>
                    </td>
                    <td>{i.baseUnit}</td>
                    <td className="n t-num">
                      {i.salePrice ? formatAmount(i.salePrice) : ''}
                      {i.saleTaxCodeId && taxName.has(i.saleTaxCodeId) ? (
                        <span className="t-sub">{taxName.get(i.saleTaxCodeId)!.code}</span>
                      ) : null}
                    </td>
                    <td className="n t-num">{i.reorderLevel ? formatQty(i.reorderLevel) : ''}</td>
                    <td>
                      <span className={`t-badge ${i.isActive ? 'is-ok' : ''}`}>
                        {i.isActive ? 'نشط' : 'موقوف'}
                      </span>
                      {!i.isStocked ? (
                        <span className="t-badge">خدمي</span>
                      ) : i.tracking !== 'none' ? (
                        <span className="t-badge is-info">{TRACKING[i.tracking]}</span>
                      ) : null}
                    </td>
                    {manage ? (
                      <td>
                        <div className="t-row">
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => open(i)}
                          >
                            تعديل
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setUnits(i)}
                          >
                            الوحدات
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setToggling(i)}
                          >
                            {i.isActive ? 'إيقاف' : 'تفعيل'}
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
      {dialog ? (
        <Dialog
          title={dialog.edit ? 'تعديل صنف' : 'صنف جديد'}
          onClose={() => setDialog(null)}
          wide
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setDialog(null)}>
                إلغاء
              </button>
              <button
                type="submit"
                form="item-form"
                className="t-btn t-btn-primary"
                disabled={busy || priceBad || reorderBad}
              >
                حفظ
              </button>
            </>
          }
        >
          <form id="item-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
            {dialogError ? <Alert tone="bad" title={dialogError} /> : null}
            <Field
              label="رمز الصنف (SKU)"
              value={form.sku}
              onChange={(e) => setForm({ ...form, sku: e.target.value })}
              disabled={!!dialog.edit}
              required
              pattern="[0-9A-Za-z._\-]{1,40}"
              title="حروف إنجليزية وأرقام و . _ -"
              dir="ltr"
            />
            <Field
              label="الباركود"
              value={form.barcode}
              onChange={(e) => setForm({ ...form, barcode: e.target.value })}
              maxLength={64}
              dir="ltr"
            />
            <Field
              label="الاسم بالعربية"
              value={form.nameAr}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
              required
              maxLength={200}
            />
            <Field
              label="الاسم بالإنجليزية"
              value={form.nameEn}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
              required
              maxLength={200}
              dir="ltr"
            />
            <Field
              label="وحدة الأساس"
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
                صنف مخزني
              </label>
            ) : null}
            {form.isStocked ? (
              <SelectField
                label="التتبع"
                value={form.tracking}
                onChange={(e) => setForm({ ...form, tracking: e.target.value as Item['tracking'] })}
              >
                {(Object.keys(TRACKING) as Item['tracking'][]).map((t) => (
                  <option key={t} value={t}>
                    {TRACKING[t]}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <Field
              label="سعر البيع"
              value={form.salePrice}
              onChange={(e) => setForm({ ...form, salePrice: e.target.value })}
              inputMode="decimal"
              dir="ltr"
              error={priceBad ? 'رقم موجب بحد أقصى 6 كسور' : null}
            />
            {taxes.data ? (
              <SelectField
                label="ضريبة البيع"
                value={form.saleTaxCodeId}
                onChange={(e) => setForm({ ...form, saleTaxCodeId: e.target.value })}
              >
                <option value="">بدون</option>
                {taxes.data
                  .filter((t) => t.isActive || t.id === form.saleTaxCodeId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} {t.nameAr}
                    </option>
                  ))}
              </SelectField>
            ) : null}
            <Field
              label="حد إعادة الطلب"
              value={form.reorderLevel}
              onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })}
              inputMode="decimal"
              dir="ltr"
              error={reorderBad ? 'رقم موجب بحد أقصى 4 كسور' : null}
            />
          </form>
        </Dialog>
      ) : null}
      {toggling ? (
        <Confirm
          title={toggling.isActive ? 'إيقاف صنف' : 'تفعيل صنف'}
          action={toggling.isActive ? 'إيقاف الصنف' : 'تفعيل الصنف'}
          danger={toggling.isActive}
          busy={busy}
          onClose={() => setToggling(null)}
          onConfirm={() => void toggle(toggling)}
        >
          {toggling.isActive
            ? `لن يظهر «${toggling.nameAr}» في المستندات الجديدة.`
            : `سيعود «${toggling.nameAr}» للاستخدام.`}
        </Confirm>
      ) : null}
      {units ? <UnitsDialog item={units} onClose={() => setUnits(null)} /> : null}
    </>
  );
}
