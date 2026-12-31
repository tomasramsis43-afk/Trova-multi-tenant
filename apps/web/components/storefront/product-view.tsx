'use client';

import Link from 'next/link';
import { useState } from 'react';
import { MAX_QTY } from '../../lib/storefront/cart';
import { imageUrl } from '../../lib/storefront/safe';
import type { ProductDetail } from '../../lib/storefront/types';
import { AddButton } from './add-button';
import { Photo, Price } from './product-card';
import { QtyStepper } from './qty';

export function ProductView({
  slug,
  product,
  currency,
}: {
  slug: string;
  product: ProductDetail;
  currency: string;
}) {
  const images = product.imageIds.length
    ? product.imageIds
    : product.imageId
      ? [product.imageId]
      : [];
  const [shown, setShown] = useState(0);
  const [qty, setQty] = useState(1);
  const max = product.stock === 'low' && product.left ? Math.max(1, product.left) : MAX_QTY;
  return (
    <div className="st-detail">
      <div className="st-gallery">
        <Photo src={imageUrl(slug, images[shown])} alt={product.name} />
        {images.length > 1 && (
          <div className="st-thumbs">
            {images.map((id, i) => (
              <button
                key={id}
                type="button"
                aria-label={`صورة ${i + 1}`}
                aria-pressed={i === shown}
                onClick={() => setShown(i)}
              >
                <Photo src={imageUrl(slug, id)} alt="" />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="st-buy">
        <h1 className="st-h1">{product.name}</h1>
        <p className="st-buy-price">
          <Price value={product.price} currency={currency} />
          <span className="st-muted">شامل الضريبة</span>
        </p>
        {product.offer && <p className="st-offer">عرض: {product.offer}</p>}
        {product.variants.length ? (
          <nav className="st-buy-row" aria-label="الخيارات">
            {product.variants.map((v) => (
              <Link
                key={v.id}
                className={`st-btn ${v.id === product.id ? 'st-btn-fill' : 'st-btn-line'}`}
                aria-current={v.id === product.id ? 'true' : undefined}
                href={`/s/${slug}/products/${v.id}`}
              >
                {v.label}
                {v.stock === 'out' ? ' (نفد)' : ''}
              </Link>
            ))}
          </nav>
        ) : null}
        {product.stock === 'out' ? (
          <>
            <p className="st-out">نفد من المخزون</p>
            <Link className="st-btn st-btn-line" href={`/s/${slug}/products`}>
              تصفح باقي المنتجات
            </Link>
          </>
        ) : (
          <>
            <p className={product.stock === 'low' ? 'st-low' : 'st-ok'}>
              {product.stock !== 'low'
                ? 'متوفر'
                : product.left
                  ? `الكمية المتبقية: ${product.left}`
                  : 'الكمية محدودة'}
            </p>
            <div className="st-buy-row">
              <QtyStepper label={product.name} value={qty} max={max} onChange={setQty} />
              <AddButton
                big
                slug={slug}
                productId={product.id}
                name={product.name}
                qty={qty}
                max={max}
              />
            </div>
            <Link className="st-link" href={`/s/${slug}/cart`}>
              الذهاب إلى السلة
            </Link>
          </>
        )}
        {product.description && <p className="st-text">{product.description}</p>}
      </div>
    </div>
  );
}
