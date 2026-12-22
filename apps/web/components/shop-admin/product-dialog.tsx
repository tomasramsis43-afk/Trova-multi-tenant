'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { Messages, useAction } from '../sales/common';
import { Check, TextArea, UploadButton } from '../site-admin/fields';
import { Dialog, Field, SelectField } from '../ui';
import { PROBLEM, SHOP, type Category, type Product } from './data';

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
  });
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
        },
      });
      onSaved();
    });
  }

  return (
    <Dialog
      wide
      title={`تعديل ${product.itemName}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            إلغاء
          </button>
          <button type="submit" form="product-form" className="t-btn t-btn-primary" disabled={busy}>
            حفظ
          </button>
        </>
      }
    >
      <Messages error={error} />
      <form id="product-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <Field
          label="الاسم في المتجر"
          hint="اتركه فارغًا لاستخدام اسم الصنف."
          placeholder={product.itemName}
          maxLength={200}
          value={form.title}
          onChange={(e) => set({ title: e.target.value })}
        />
        <TextArea
          label="الوصف"
          maxLength={5000}
          rows={5}
          value={form.description}
          onChange={(e) => set({ description: e.target.value })}
        />
        <SelectField
          label="التصنيف"
          value={form.categoryId}
          onChange={(e) => set({ categoryId: e.target.value })}
        >
          <option value="">بدون تصنيف</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </SelectField>
        <div className="t-field" role="group" aria-label="صور المنتج">
          <span className="t-label">الصور (حتى {MAX_IMAGES}، والأولى هي الرئيسية)</span>
          <div className="web-img">
            {form.imageIds.map((id, i) => (
              <div key={id} className="web-card">
                <img className="web-thumb" src={`${IMAGES}/${id}`} alt={`صورة ${i + 1}`} />
                <div className="t-row">
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    aria-label={`تقديم الصورة ${i + 1}`}
                    disabled={i === 0}
                    onClick={() => shift(i, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    aria-label={`تأخير الصورة ${i + 1}`}
                    disabled={i === form.imageIds.length - 1}
                    onClick={() => shift(i, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    aria-label={`حذف الصورة ${i + 1}`}
                    onClick={() => set({ imageIds: form.imageIds.filter((x) => x !== id) })}
                  >
                    حذف
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div>
            <UploadButton
              endpoint={IMAGES}
              label="إضافة صورة"
              disabled={form.imageIds.length >= MAX_IMAGES}
              // An upload finishes after other edits, so it adds to the latest list.
              onUploaded={(id) => setForm((f) => ({ ...f, imageIds: [...f.imageIds, id] }))}
            />
          </div>
        </div>
        <Check
          label="منشور في المتجر"
          checked={form.isPublished}
          disabled={Boolean(product.problem) && !form.isPublished}
          onChange={(isPublished) => set({ isPublished })}
        />
        {product.problem ? <p className="t-error">{PROBLEM[product.problem]}</p> : null}
        <Check
          label="منتج مميز"
          checked={form.isFeatured}
          onChange={(isFeatured) => set({ isFeatured })}
        />
        <Check
          label="يُصنع عند الطلب (يُباع مهما كان الرصيد)"
          checked={form.madeToOrder}
          onChange={(madeToOrder) => set({ madeToOrder })}
        />
      </form>
    </Dialog>
  );
}
