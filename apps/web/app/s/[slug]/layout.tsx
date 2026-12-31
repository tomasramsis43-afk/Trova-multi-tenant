import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { CSSProperties, ReactNode } from 'react';
import { Footer } from '../../../components/storefront/footer';
import { Header } from '../../../components/storefront/header';
import { accentColors, imageUrl } from '../../../lib/storefront/safe';
import { getSite } from '../../../lib/storefront/server';

type Props = { params: Promise<{ slug: string }>; children: ReactNode };

export async function generateMetadata({ params }: Omit<Props, 'children'>): Promise<Metadata> {
  const { slug } = await params;
  const site = await getSite(slug);
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host');
  const proto = h.get('x-forwarded-proto') ?? 'https';
  const description = (site.tagline || site.about || site.name).slice(0, 160);
  const cover = imageUrl(slug, site.coverId ?? site.logoId);
  const logo = imageUrl(slug, site.logoId);
  return {
    metadataBase:
      host && /^[\w.:-]+$/.test(host)
        ? new URL(`${proto === 'http' ? 'http' : 'https'}://${host}`)
        : undefined,
    title: { absolute: site.name, template: `%s | ${site.name}` },
    description,
    // A company's site never wears Trova's icon: without a logo it has a blank one.
    icons: { icon: logo ?? 'data:,', apple: logo ?? undefined },
    openGraph: {
      title: site.name,
      description,
      siteName: site.name,
      locale: 'ar_SA',
      type: 'website',
      images: cover ? [cover] : [],
    },
    twitter: { card: cover ? 'summary_large_image' : 'summary' },
  };
}

export default async function SiteLayout({ params, children }: Props) {
  const { slug } = await params;
  const site = await getSite(slug);
  const { accent, on, ink } = accentColors(site.accent);
  const colors = { '--st-accent': accent, '--st-on': on, '--st-ink': ink, '--accent': ink };
  const contact = Boolean(
    site.phone || site.whatsapp || site.email || site.address || site.contactForm,
  );
  return (
    <div className="st-site" style={colors as CSSProperties}>
      <a className="st-skip" href="#st-main">
        تخطَّ إلى المحتوى
      </a>
      <Header
        slug={slug}
        name={site.name}
        logoId={site.logoId}
        shop={Boolean(site.shop)}
        pages={site.pages}
        contact={contact}
        appointments={site.appointments}
        booking={site.booking}
      />
      <main id="st-main">{children}</main>
      <Footer slug={slug} site={site} />
    </div>
  );
}
