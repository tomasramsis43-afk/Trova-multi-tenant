'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCart } from '../../lib/storefront/cart';
import { imageUrl } from '../../lib/storefront/safe';
import { Icon } from './icons';

export function Header({
  slug,
  name,
  logoId,
  shop,
  pages,
  contact,
  appointments,
  booking,
}: {
  slug: string;
  name: string;
  logoId: string | null;
  shop: boolean;
  pages: { slug: string; title: string }[];
  contact: boolean;
  appointments?: boolean | undefined;
  booking?: boolean | undefined;
}) {
  const path = usePathname();
  const cart = useCart(slug);
  const count = cart?.reduce((n, l) => n + l.qty, 0) ?? 0;
  const home = `/s/${slug}`;
  const logo = imageUrl(slug, logoId);
  const links = [
    ...(booking ? [{ href: `${home}/booking`, label: 'احجز' }] : []),
    ...(appointments ? [{ href: `${home}/appointment`, label: 'طلب موعد' }] : []),
    ...(shop ? [{ href: `${home}/products`, label: 'المنتجات' }] : []),
    ...pages.map((p) => ({ href: `${home}/p/${p.slug}`, label: p.title })),
    ...(contact ? [{ href: `${home}#contact`, label: 'تواصل معنا' }] : []),
  ];
  return (
    <header className="st-header">
      <div className="st-wrap st-header-in">
        <Link className="st-brand" href={home}>
          {logo && <img src={logo} alt="" width={40} height={40} />}
          <span>{name}</span>
        </Link>
        {links.length > 0 && (
          <nav className="st-nav" aria-label="القائمة الرئيسية">
            {links.map((l) => (
              <Link key={l.href} href={l.href} aria-current={path === l.href ? 'page' : undefined}>
                {l.label}
              </Link>
            ))}
          </nav>
        )}
        {shop && (
          <Link
            className="st-bag"
            href={`${home}/cart`}
            aria-label={count ? `السلة، بها ${count} من القطع` : 'السلة'}
          >
            <Icon name="bag" />
            <span className="st-bag-label">السلة</span>
            {count > 0 && <span className="st-bag-count">{count}</span>}
          </Link>
        )}
      </div>
    </header>
  );
}
