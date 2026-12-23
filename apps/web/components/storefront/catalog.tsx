'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { visitorError } from '../../lib/storefront/errors';
import { productQuery, SORTS, type Filters } from '../../lib/storefront/query';
import { publicPath } from '../../lib/storefront/safe';
import type { Category, PublicProduct } from '../../lib/storefront/types';
import { ProductGrid } from './product-card';

export function Catalog({
  slug,
  currency,
  categories,
  filters,
  initial,
  total,
}: {
  slug: string;
  currency: string;
  categories: Category[];
  filters: Filters;
  initial: PublicProduct[];
  total: number;
}) {
  const router = useRouter();
  const [rows, setRows] = useState(initial);
  const [count, setCount] = useState(total);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const base = `/s/${slug}/products`;
  const go = (next: Filters) => router.push(base + productQuery(next));

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get('q') ?? '').trim();
    go({ ...filters, q });
  }

  async function more() {
    setBusy(true);
    setError('');
    try {
      const next = await api<{ rows: PublicProduct[]; total: number }>(
        `${publicPath(slug)}/products${productQuery(filters, rows.length)}`,
      );
      setRows((r) => [...r, ...next.rows.filter((n) => !r.some((x) => x.id === n.id))]);
      setCount(next.rows.length ? next.total : rows.length);
    } catch (e) {
      setError(visitorError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="st-filters">
        <form role="search" action={base} onSubmit={search} className="st-search">
          <input
            className="st-input"
            type="search"
            name="q"
            aria-label="ابحث في المنتجات"
            placeholder="ابحث في المنتجات"
            maxLength={80}
            defaultValue={filters.q}
          />
          <button className="st-btn st-btn-fill">بحث</button>
        </form>
        <label className="st-sort">
          <span>الترتيب</span>
          <select
            className="st-input"
            value={filters.sort}
            onChange={(e) => go({ ...filters, sort: e.target.value })}
          >
            {SORTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {categories.length > 0 && (
        <nav className="st-chips" aria-label="التصنيفات">
          {[{ id: '', name: 'الكل' }, ...categories].map((c) => (
            <Link
              key={c.id}
              href={base + productQuery({ ...filters, category: c.id })}
              aria-current={filters.category === c.id ? 'true' : undefined}
            >
              {c.name}
            </Link>
          ))}
        </nav>
      )}
      {rows.length === 0 ? (
        <div className="st-empty">
          <p>{filters.q ? `لا توجد نتائج عن «${filters.q}».` : 'لا توجد منتجات هنا بعد.'}</p>
          {(filters.q || filters.category) && (
            <Link className="st-btn st-btn-line" href={base}>
              عرض كل المنتجات
            </Link>
          )}
        </div>
      ) : (
        <ProductGrid slug={slug} products={rows} currency={currency} />
      )}
      {error && (
        <p className="st-alert" role="alert">
          {error}
        </p>
      )}
      {rows.length < count && (
        <button type="button" className="st-btn st-btn-line st-more" disabled={busy} onClick={more}>
          {busy ? 'جارٍ التحميل' : 'عرض المزيد'}
        </button>
      )}
    </>
  );
}
