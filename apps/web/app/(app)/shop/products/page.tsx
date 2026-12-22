'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  ConfirmDialog,
  Messages,
  useAction,
  useLoad,
  useMoney,
} from '../../../../components/sales/common';
import { CategoriesDialog } from '../../../../components/shop-admin/categories-dialog';
import {
  PROBLEM,
  SHOP,
  stockText,
  type Category,
  type Product,
} from '../../../../components/shop-admin/data';
import { ItemPicker } from '../../../../components/shop-admin/item-picker';
import { ProductDialog } from '../../../../components/shop-admin/product-dialog';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const PAGE = 50;

export default function ShopProductsPage() {
  const { access } = useSession();
  const { money, currency } = useMoney();
  const manage = can(access, 'shop.products.manage');
  const [input, setInput] = useState('');
  const [filter, setFilter] = useState({ q: '', categoryId: '', published: '', offset: 0 });
  const { q, categoryId, published, offset } = filter;
  const narrow = (patch: Partial<typeof filter>) =>
    setFilter((f) => ({ ...f, offset: 0, ...patch }));
  useEffect(() => {
    const t = window.setTimeout(
      () => setFilter((f) => (f.q === input.trim() ? f : { ...f, q: input.trim(), offset: 0 })),
      300,
    );
    return () => window.clearTimeout(t);
  }, [input]);
  const query = new URLSearchParams({
    ...(q ? { q } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(published ? { published } : {}),
    limit: String(PAGE),
    offset: String(offset),
  }).toString();
  const list = useLoad(
    () => api<{ rows: Product[]; total: number }>(`${SHOP}/products?${query}`),
    query,
  );
  const categories = useLoad(() => api<Category[]>(`${SHOP}/categories`), 'shop-categories');
  const { busy, error, notice, run } = useAction();
  const [picking, setPicking] = useState(false);
  const [managing, setManaging] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [removing, setRemoving] = useState<Product | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  async function act(fn: () => Promise<string | void>) {
    setAdded(null);
    if (await run(fn)) setRemoving(null);
    list.reload();
  }

  const categoryName = (id: string | null) => categories.data?.find((c) => c.id === id)?.name ?? '';

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>منتجات المتجر</h1>
          <p>أصناف من المخزون تظهر في متجرك. السعر والضريبة من الصنف نفسه.</p>
        </div>
        {manage ? (
          <div className="t-actions">
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setManaging(true)}
            >
              التصنيفات
            </button>
            <button type="button" className="t-btn t-btn-primary" onClick={() => setPicking(true)}>
              إضافة أصناف
            </button>
          </div>
        ) : null}
      </div>
      <Messages error={list.error ?? categories.error ?? error} notice={added ?? notice} />
      <div className="t-row">
        <input
          className="t-input"
          style={{ maxWidth: 260 }}
          type="search"
          aria-label="بحث في المنتجات"
          placeholder="اسم المنتج أو رمزه"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <select
          className="t-select"
          style={{ width: 'auto' }}
          aria-label="التصنيف"
          value={categoryId}
          onChange={(e) => narrow({ categoryId: e.target.value })}
        >
          <option value="">كل التصنيفات</option>
          {(categories.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          className="t-select"
          style={{ width: 'auto' }}
          aria-label="النشر"
          value={published}
          onChange={(e) => narrow({ published: e.target.value })}
        >
          <option value="">الكل</option>
          <option value="true">المنشورة</option>
          <option value="false">غير المنشورة</option>
        </select>
      </div>
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          {list.data.rows.length ? (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>المنتج</th>
                    <th>التصنيف</th>
                    <th className="n">السعر شامل الضريبة ({currency})</th>
                    <th className="n">المتاح</th>
                    <th>منشور</th>
                    <th>
                      <span className="t-sr">إجراءات</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.rows.map((p) => {
                    const name = p.title ?? p.itemName;
                    return (
                      <tr key={p.id}>
                        <td>
                          <div className="web-img">
                            {p.imageIds[0] ? (
                              <img
                                className="web-thumb is-small"
                                src={`${SHOP}/images/${p.imageIds[0]}`}
                                alt=""
                              />
                            ) : (
                              <span className="web-thumb is-small" aria-hidden="true" />
                            )}
                            <span>
                              <b>{name}</b>{' '}
                              {p.isFeatured ? <span className="t-badge is-info">مميز</span> : null}
                              <br />
                              <span className="t-muted">{p.sku}</span>
                              {p.problem ? (
                                <span className="t-error">
                                  <br />
                                  {PROBLEM[p.problem]}{' '}
                                  <Link href="/inventory/items">عدّل الصنف {p.sku}</Link>
                                </span>
                              ) : null}
                            </span>
                          </div>
                        </td>
                        <td>{categoryName(p.categoryId)}</td>
                        <td className="n t-num">
                          {p.priceWithTax === null ? '' : money(p.priceWithTax)}
                        </td>
                        <td className="n t-num">{stockText(p)}</td>
                        <td>
                          <label className="t-check web-check-row">
                            <input
                              type="checkbox"
                              role="switch"
                              aria-label={`نشر ${name}`}
                              checked={p.isPublished}
                              disabled={!manage || busy || (!p.isPublished && Boolean(p.problem))}
                              onChange={(e) => {
                                const isPublished = e.target.checked;
                                void act(async () => {
                                  await api(`${SHOP}/products/${p.id}`, {
                                    method: 'PATCH',
                                    body: { isPublished },
                                  });
                                });
                              }}
                            />
                          </label>
                        </td>
                        <td>
                          {manage ? (
                            <div className="t-row">
                              <button
                                type="button"
                                className="t-btn t-btn-ghost t-btn-sm"
                                aria-label={`تعديل ${name}`}
                                onClick={() => setEditing(p)}
                              >
                                تعديل
                              </button>
                              <button
                                type="button"
                                className="t-btn t-btn-ghost t-btn-sm"
                                aria-label={`إزالة ${name}`}
                                onClick={() => setRemoving(p)}
                              >
                                إزالة
                              </button>
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="لا توجد منتجات" icon="info">
              {q || categoryId || published
                ? 'غيّر البحث أو التصفية.'
                : 'أضف أصنافًا لتظهر في متجرك.'}
            </Empty>
          )}
          {list.data.total > PAGE ? (
            <div className="t-panel-f">
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={offset === 0}
                onClick={() => narrow({ offset: Math.max(0, offset - PAGE) })}
              >
                السابق
              </button>
              <span className="t-muted t-num">
                {offset + 1} - {Math.min(offset + PAGE, list.data.total)} / {list.data.total}
              </span>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={offset + PAGE >= list.data.total}
                onClick={() => narrow({ offset: offset + PAGE })}
              >
                التالي
              </button>
            </div>
          ) : null}
        </section>
      )}
      {picking ? (
        <ItemPicker
          onClose={() => setPicking(false)}
          onAdded={(n) => {
            setPicking(false);
            setAdded(`أُضيفت ${n} من الأصناف غير منشورة. راجعها ثم انشرها.`);
            list.reload();
          }}
        />
      ) : null}
      {managing ? (
        <CategoriesDialog
          categories={categories.data ?? []}
          onChanged={() => {
            categories.reload();
            list.reload();
          }}
          onClose={() => setManaging(false)}
        />
      ) : null}
      {editing ? (
        <ProductDialog
          product={editing}
          categories={categories.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          title="إزالة من المتجر"
          confirm="إزالة"
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() =>
            void act(async () => {
              await api(`${SHOP}/products/${removing.id}`, { method: 'DELETE' });
              return 'أُزيل المنتج من المتجر.';
            })
          }
        >
          يُزال «{removing.title ?? removing.itemName}» من المتجر، ويبقى الصنف في المخزون.
        </ConfirmDialog>
      ) : null}
    </>
  );
}
