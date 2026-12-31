import Link from 'next/link';
import { currencyLabel } from '../../lib/format';
import { amountText } from '../../lib/storefront/money';
import { imageUrl } from '../../lib/storefront/safe';
import type { PublicProduct } from '../../lib/storefront/types';
import { AddButton } from './add-button';
import { Icon } from './icons';

export function Price({ value, currency }: { value: string; currency: string }) {
  return (
    <span className="st-price">
      <b>{amountText(value)}</b> <small>{currencyLabel(currency)}</small>
    </span>
  );
}

export function Photo({ src, alt }: { src: string | null; alt: string }) {
  return (
    <span className="st-photo">
      {src ? <img src={src} alt={alt} loading="lazy" /> : <Icon name="image" />}
    </span>
  );
}

export function ProductGrid({
  slug,
  products,
  currency,
}: {
  slug: string;
  products: PublicProduct[];
  currency: string;
}) {
  return (
    <ul className="st-grid">
      {products.map((p) => (
        <li key={p.id} className="st-product" data-out={p.stock === 'out' || undefined}>
          <Link href={`/s/${slug}/products/${p.id}`}>
            <Photo src={imageUrl(slug, p.imageId)} alt="" />
            <span className="st-product-name">{p.name}</span>
          </Link>
          <Price value={p.price} currency={currency} />
          {p.offer && <span className="st-offer">عرض: {p.offer}</span>}
          {p.stock === 'out' ? (
            <span className="st-out">نفد من المخزون</span>
          ) : (
            <>
              {p.stock === 'low' && <span className="st-low">الكمية محدودة</span>}
              <AddButton slug={slug} productId={p.id} name={p.name} max={p.left ?? undefined} />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
