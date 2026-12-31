import Link from 'next/link';
import { ContactForm } from '../../../components/storefront/contact-form';
import { Icon } from '../../../components/storefront/icons';
import { ProductGrid } from '../../../components/storefront/product-card';
import { imageUrl, mailHref, safeHref, telHref, whatsappHref } from '../../../lib/storefront/safe';
import { getSite } from '../../../lib/storefront/server';

export default async function SiteHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const site = await getSite(slug);
  const { shop } = site;
  const home = `/s/${slug}`;
  const cover = imageUrl(slug, site.coverId);
  const whatsapp = whatsappHref(site.whatsapp);
  const tel = telHref(site.phone);
  const mail = mailHref(site.email);
  const map = safeHref(site.mapUrl);
  const details = Boolean(site.phone || whatsapp || site.email || site.address || site.hours);

  return (
    <>
      <section className="st-hero" data-cover={cover ? true : undefined}>
        {cover && <img className="st-cover" src={cover} alt="" />}
        <div className="st-wrap">
          <div className="st-sign">
            <h1 className="st-sign-name">{site.name}</h1>
            {site.tagline && <p className="st-sign-tag">{site.tagline}</p>}
            <div className="st-actions">
              {shop && (
                <Link className="st-btn st-btn-on st-btn-big" href={`${home}/products`}>
                  تسوّق الآن
                </Link>
              )}
              {site.appointments && (
                <Link className="st-btn st-btn-on st-btn-big" href={`${home}/appointment`}>
                  طلب موعد
                </Link>
              )}
              {site.booking && (
                <Link className="st-btn st-btn-on st-btn-big" href={`${home}/booking`}>
                  احجز
                </Link>
              )}
              {whatsapp && (
                <a
                  className={`st-btn st-btn-big ${shop || site.appointments || site.booking ? 'st-btn-onquiet' : 'st-btn-on'}`}
                  href={whatsapp}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Icon name="chat" />
                  راسلنا على واتساب
                </a>
              )}
              {!shop && tel && (
                <a className="st-btn st-btn-big st-btn-onquiet" href={tel}>
                  <Icon name="phone" />
                  اتصل بنا
                </a>
              )}
            </div>
          </div>
        </div>
      </section>

      {shop && shop.featured.length > 0 && (
        <section className="st-section st-wrap" aria-labelledby="st-featured">
          <div className="st-section-head">
            <h2 className="st-h2" id="st-featured">
              مختارات من المتجر
            </h2>
            <Link className="st-link" href={`${home}/products`}>
              كل المنتجات
            </Link>
          </div>
          <ProductGrid slug={slug} products={shop.featured} currency={shop.currency} />
        </section>
      )}

      {shop && shop.categories.length > 0 && (
        <section className="st-section st-wrap" aria-labelledby="st-categories">
          <h2 className="st-h2" id="st-categories">
            تسوّق حسب التصنيف
          </h2>
          <ul className="st-categories">
            {shop.categories.map((c) => (
              <li key={c.id}>
                <Link href={`${home}/products?category=${encodeURIComponent(c.id)}`}>{c.name}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {site.services.length > 0 && (
        <section className="st-band" aria-labelledby="st-services">
          <div className="st-section st-wrap">
            <h2 className="st-h2" id="st-services">
              خدماتنا
            </h2>
            <ul className="st-services">
              {site.services.map((s, i) => {
                const image = imageUrl(slug, s.imageId);
                return (
                  <li key={i}>
                    {image && <img src={image} alt="" loading="lazy" />}
                    <h3>{s.title}</h3>
                    {s.text && <p className="st-text">{s.text}</p>}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}

      {site.about && (
        <section className="st-section st-wrap" aria-labelledby="st-about">
          <h2 className="st-h2" id="st-about">
            من نحن
          </h2>
          <p className="st-text st-about">{site.about}</p>
        </section>
      )}

      {(details || site.contactForm) && (
        <section className="st-section st-wrap" id="contact" aria-labelledby="st-contact">
          <h2 className="st-h2" id="st-contact">
            تواصل معنا
          </h2>
          <div className="st-contact" data-form={site.contactForm || undefined}>
            {details && (
              <ul className="st-ways">
                {site.phone && (
                  <li>
                    <Icon name="phone" />
                    {tel ? (
                      <a href={tel}>
                        <bdi dir="ltr">{site.phone}</bdi>
                      </a>
                    ) : (
                      <bdi dir="ltr">{site.phone}</bdi>
                    )}
                  </li>
                )}
                {whatsapp && (
                  <li>
                    <Icon name="chat" />
                    <a href={whatsapp} target="_blank" rel="noopener noreferrer">
                      واتساب
                    </a>
                  </li>
                )}
                {site.email && (
                  <li>
                    <Icon name="mail" />
                    {mail ? <a href={mail}>{site.email}</a> : <span>{site.email}</span>}
                  </li>
                )}
                {site.address && (
                  <li>
                    <Icon name="pin" />
                    <div>
                      <p className="st-text">{site.address}</p>
                      {map && (
                        <a href={map} target="_blank" rel="noopener noreferrer">
                          افتح على الخريطة
                        </a>
                      )}
                    </div>
                  </li>
                )}
                {site.hours && (
                  <li>
                    <Icon name="clock" />
                    <p className="st-text">{site.hours}</p>
                  </li>
                )}
              </ul>
            )}
            {site.contactForm && <ContactForm slug={slug} />}
          </div>
        </section>
      )}
    </>
  );
}
