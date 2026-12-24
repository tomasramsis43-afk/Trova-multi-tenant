'use client';

import { useState, type FormEvent } from 'react';
import { useLoad } from '../sales/common';
import { api } from '../../lib/api';
import { Messages, useAction } from '../sales/common';
import { Check, TextArea, UploadButton } from '../site-admin/fields';
import { Dialog, Field, SelectField } from '../ui';
import { PROBLEM, SHOP, type Category, type Product } from './data';
import { tr } from '../../lib/i18n';

const IMAGES = `${SHOP}/images`;
const MAX_IMAGES = 6;

export function ProductDialog({
  product,
  categories,
  onClose,
  onSaved,
}: {
  product: Product;
  categories: Category[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    title: product.title ?? '',
    description: product.description ?? '',
    categoryId: product.categoryId ?? '',
    imageIds: product.imageIds,
    isPublished: product.isPublished,
    isFeatured: product.isFeatured,
    madeToOrder: product.madeToOrder,
    parentId: product.parentId ?? '',
    variantLabel: product.variantLabel ?? '',
  });
  const others = useLoad(
    () => api<{ rows: Product[] }>(`${SHOP}/products?limit=200`),
    'variant-parents',
  );
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, error, run } = useAction();

  function shift(i: number, by: 1 | -1) {
    const ids = [...form.imageIds];
    [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
    set({ imageIds: ids });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api(`${SHOP}/products/${product.id}`, {
        method: 'PATCH',
        body: {
          title: form.title.trim() || null,
          description: form.description.trim() || null,
          categoryId: form.categoryId || null,
          imageIds: form.imageIds,
          isPublished: form.isPublished,
          isFeatured: form.isFeatured,
          madeToOrder: form.madeToOrder,
          parentId: form.parentId || null,
          variantLabel: form.variantLabel.trim() || null,
        },
      });
      onSaved();
    });
  }

  return (
    <Dialog
      wide
      title={tr('تعديل {itemName}', { itemName: product.itemName })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button type="submit" form="product-form" className="t-btn t-btn-primary" disabled={busy}>
            {tr('حفظ')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      <form id="product-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <Field
          label={tr('الاسم في المتجر')}
          hint={tr('اتركه فارغًا لاستخدام اسم الصنف.')}
          placeholder={product.itemName}
          maxLength={200}
          value={form.title}
          onChange={(e) => set({ title: e.target.value })}
        />
        <TextArea
          label={tr('الوصف')}
          maxLength={5000}
          rows={5}
          value={form.description}
          onChange={(e) => set({ description: e.target.value })}
        />
        <SelectField
          label={tr('التصنيف')}
          value={form.categoryId}
          onChange={(e) => set({ categoryId: e.target.value })}
        >
          <option value="">{tr('بدون تصنيف')}</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('مقاس أو لون من منتج')}
          value={form.parentId}
          onChange={(e) => set({ parentId: e.target.value })}
        >
          <option value="">{tr('منتج مستقل')}</option>
          {(others.data?.rows ?? [])
            .filter((p) => p.id !== product.id && !p.parentId)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.title ?? p.itemName}
              </option>
            ))}
        </SelectField>
        <Field
          label={tr('اسم الخيار (مثل: أحمر / L)')}
          maxLength={80}
          value={form.variantLabel}
          onChange={(e) => set({ variantLabel: e.target.value })}
        />
        <div className="t-field" role="group" aria-label={tr('صور المنتج')}>
          <span className="t-label">
            {tr('الصور (حتى {max}، والأولى هي الرئيسية)', { max: MAX_IMAGES })}
          </span>
          <div className="web-img">
            {form.imageIds.map((id, i) => (
              <div key={id} className="web-card">
                <img
                  className="web-thumb"
                  src={`${IMAGES}/${id}`}
                  alt={tr('صورة {value}', { value: i + 1 })}
                />
                <div className="t-row">
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    aria-label={tr('تقديم الصورة {value}', { value: i + 1 })}
                    disabled={i === 0}
                    onClick={() => shift(i, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    aria-label={tr('تأخير الصورة {value}', { value: i + 1 })}
                    disabled={i === form.imageIds.length - 1}
                    onClick={() => shift(i, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    aria-label={tr('حذف الصورة {value}', { value: i + 1 })}
                    onClick={() => set({ imageIds: form.imageIds.filter((x) => x !== id) })}
                  >
                    {tr('حذف')}
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div>
            <UploadButton
              endpoint={IMAGES}
              label={tr('إضافة صورة')}
              disabled={form.imageIds.length >= MAX_IMAGES}
              // An upload finishes after other edits, so it adds to the latest list.
              onUploaded={(id) => setForm((f) => ({ ...f, imageIds: [...f.imageIds, id] }))}
            />
          </div>
        </div>
        <Check
          label={tr('منشور في المتجر')}
          checked={form.isPublished}
          disabled={Boolean(product.problem) && !form.isPublished}
          onChange={(isPublished) => set({ isPublished })}
        />
        {product.problem ? <p className="t-error">{tr(PROBLEM[product.problem])}</p> : null}
        <Check
          label={tr('منتج مميز')}
          checked={form.isFeatured}
          onChange={(isFeatured) => set({ isFeatured })}
        />
        <Check
          label={tr('يُصنع عند الطلب (يُباع مهما كان الرصيد)')}
          checked={form.madeToOrder}
          onChange={(madeToOrder) => set({ madeToOrder })}
        />
      </form>
    </Dialog>
  );
}
