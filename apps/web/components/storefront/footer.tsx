import Link from 'next/link';
import { safeHref } from '../../lib/storefront/safe';
import type { PublicSite, Social } from '../../lib/storefront/types';

const NETWORKS: [keyof Social, string][] = [
  ['instagram', 'إنستغرام'],
  ['x', 'إكس'],
  ['facebook', 'فيسبوك'],
  ['tiktok', 'تيك توك'],
  ['snapchat', 'سناب شات'],
  ['youtube', 'يوتيوب'],
];

export function Footer({ slug, site }: { slug: string; site: PublicSite }) {
  const social = NETWORKS.flatMap(([key, label]) => {
    const href = safeHref(site.social?.[key]);
    return href?.startsWith('https:') ? [{ href, label }] : [];
  });
  const legal = site.legal;
  return (
    <footer className="st-footer">
      <div className="st-wrap st-footer-in">
        <p className="st-footer-name">{site.name}</p>
        {site.pages.length > 0 && (
          <nav aria-label="صفحات الموقع" className="st-footer-links">
            {site.pages.map((p) => (
              <Link key={p.slug} href={`/s/${slug}/p/${p.slug}`}>
                {p.title}
              </Link>
            ))}
          </nav>
        )}
        {social.length > 0 && (
          <ul className="st-footer-links" aria-label="حساباتنا">
            {social.map((s) => (
              <li key={s.label}>
                <a href={s.href} target="_blank" rel="noopener noreferrer">
                  {s.label}
                </a>
              </li>
            ))}
          </ul>
        )}
        <div className="st-footer-legal">
          {legal?.legalName && <span>{legal.legalName}</span>}
          {legal?.crNumber && (
            <span>
              السجل التجاري: <bdi>{legal.crNumber}</bdi>
            </span>
          )}
          {legal?.vatNumber && (
            <span>
              الرقم الضريبي: <bdi>{legal.vatNumber}</bdi>
            </span>
          )}
          <span>يعمل على Trova</span>
        </div>
      </div>
    </footer>
  );
}
