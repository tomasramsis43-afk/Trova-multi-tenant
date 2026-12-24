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
import { QuickWebProduct } from '../../../../components/journey/quick-web-product';
import { Dialog, Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { journeyOf } from '../../../../lib/journey';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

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
  const [creating, setCreating] = useState(false);
  // An online shop makes its products here, item and all, when its tax details can be read.
  const online = journeyOf(access.company.sector)?.kind === 'online';
  const company = useLoad(
    () =>
      online && can(access, 'company.settings.view') && can(access, 'inventory.items.manage')
        ? api<{ vatNumber: string | null }>('/v1/company')
        : Promise.resolve(null),
    String(online),
  );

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
          <h1>{tr('منتجات المتجر')}</h1>
          <p>{tr('أصناف من المخزون تظهر في متجرك. السعر والضريبة من الصنف نفسه.')}</p>
        </div>
        {manage ? (
          <div className="t-actions">
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setManaging(true)}
            >
              {tr('التصنيفات')}
            </button>
            <button
              type="button"
              className={`t-btn t-btn-${company.data ? 'secondary' : 'primary'}`}
              onClick={() => setPicking(true)}
            >
              {tr('إضافة أصناف')}
            </button>
            {company.data ? (
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={() => setCreating(true)}
              >
                {tr('منتج جديد')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <Messages error={list.error ?? categories.error ?? error} notice={added ?? notice} />
      <div className="t-row">
        <input
          className="t-input"
          style={{ maxWidth: 260 }}
          type="search"
          aria-label={tr('بحث في المنتجات')}
          placeholder={tr('اسم المنتج أو رمزه')}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <select
          className="t-select"
          style={{ width: 'auto' }}
          aria-label={tr('التصنيف')}
          value={categoryId}
          onChange={(e) => narrow({ categoryId: e.target.value })}
        >
          <option value="">{tr('كل التصنيفات')}</option>
          {(categories.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          className="t-select"
          style={{ width: 'auto' }}
          aria-label={tr('النشر')}
          value={published}
          onChange={(e) => narrow({ published: e.target.value })}
        >
          <option value="">{tr('الكل')}</option>
          <option value="true">{tr('المنشورة')}</option>
          <option value="false">{tr('غير المنشورة')}</option>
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
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('المنتج')}</th>
                    <th>{tr('التصنيف')}</th>
                    <th className="n">{tr('السعر شامل الضريبة ({currency})', { currency })}</th>
                    <th className="n">{tr('المتاح')}</th>
                    <th>{tr('منشور')}</th>
                    <th>
                      <span className="t-sr">{tr('إجراءات')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.rows.map((p) => {
                    const name = p.title ?? p.itemName;
                    return (
                      <tr key={p.id}>
                        <td className="c-wide">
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
                              {p.isFeatured ? (
                                <span className="t-badge is-info">{tr('مميز')}</span>
                              ) : null}
                              <br />
                              <span className="t-muted">{p.sku}</span>
                              {p.problem ? (
                                <span className="t-error">
                                  <br />
                                  {tr(PROBLEM[p.problem])}{' '}
                                  <Link href="/inventory/items">
                                    {tr('عدّل الصنف {sku}', { sku: p.sku })}
                                  </Link>
                                </span>
                              ) : null}
                            </span>
                          </div>
                        </td>
                        <td data-label={tr('التصنيف')}>{categoryName(p.categoryId)}</td>
                        <td
                          data-label={tr('السعر شامل الضريبة ({currency})', { currency })}
                          className="n t-num"
                        >
                          {p.priceWithTax === null ? '' : money(p.priceWithTax)}
                        </td>
                        <td data-label={tr('المتاح')} className="n t-num">
                          {stockText(p)}
                        </td>
                        <td data-label={tr('منشور')}>
                          <label className="t-check web-check-row">
                            <input
                              type="checkbox"
                              role="switch"
                              aria-label={tr('نشر {name}', { name })}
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
                        <td className="c-wide">
                          {manage ? (
                            <div className="t-row">
                              <button
                                type="button"
                                className="t-btn t-btn-ghost t-btn-sm"
                                aria-label={tr('تعديل {name}', { name })}
                                onClick={() => setEditing(p)}
                              >
                                {tr('تعديل')}
                              </button>
                              <button
                                type="button"
                                className="t-btn t-btn-ghost t-btn-sm"
                                aria-label={tr('إزالة {name}', { name })}
                                onClick={() => setRemoving(p)}
                              >
                                {tr('إزالة')}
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
            <Empty title={tr('لا توجد منتجات')} icon="info">
              {q || categoryId || published
                ? tr('غيّر البحث أو التصفية.')
                : tr('أضف أصنافًا لتظهر في متجرك.')}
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
                {tr('السابق')}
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
                {tr('التالي')}
              </button>
            </div>
          ) : null}
        </section>
      )}
      {creating ? (
        <Dialog
          title={tr('منتج جديد')}
          onClose={() => {
            setCreating(false);
            list.reload();
          }}
          footer={null}
        >
          <QuickWebProduct
            registered={Boolean(company.data?.vatNumber)}
            onClose={() => {
              setCreating(false);
              list.reload();
            }}
          />
        </Dialog>
      ) : null}
      {picking ? (
        <ItemPicker
          onClose={() => setPicking(false)}
          onAdded={(n) => {
            setPicking(false);
            setAdded(tr('أُضيفت {n} من الأصناف غير منشورة. راجعها ثم انشرها.', { n }));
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
          title={tr('إزالة من المتجر')}
          confirm={tr('إزالة')}
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() =>
            void act(async () => {
              await api(`${SHOP}/products/${removing.id}`, { method: 'DELETE' });
              return tr('أُزيل المنتج من المتجر.');
            })
          }
        >
          {tr('يُزال «{name}» من المتجر، ويبقى الصنف في المخزون.', {
            name: removing.title ?? removing.itemName,
          })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
