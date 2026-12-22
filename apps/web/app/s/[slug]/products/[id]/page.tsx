import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { ProductView } from '../../../../../components/storefront/product-view';
import { ClosedShop } from '../../../../../components/storefront/states';
import { imageUrl, isUuid } from '../../../../../lib/storefront/safe';
import { getSite, publicGet } from '../../../../../lib/storefront/server';
import type { ProductDetail } from '../../../../../lib/storefront/types';

type Props = { params: Promise<{ slug: string; id: string }> };

const getProduct = cache((slug: string, id: string) => {
  if (!isUuid(id)) notFound();
  return publicGet<ProductDetail>(slug, `/products/${id}`);
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, id } = await params;
  const site = await getSite(slug);
  if (!site.shop) return { title: 'المتجر' };
  const product = await getProduct(slug, id);
  const image = imageUrl(slug, product.imageId);
  const description = (product.description || product.name).slice(0, 160);
  return {
    title: product.name,
    description,
    openGraph: { title: product.name, description, images: image ? [image] : undefined },
  };
}

export default async function ProductPage({ params }: Props) {
  const { slug, id } = await params;
  const { shop } = await getSite(slug);
  if (!shop) return <ClosedShop slug={slug} />;
  const product = await getProduct(slug, id);
  return (
    <div className="st-section st-wrap">
      <Link className="st-link" href={`/s/${slug}/products`}>
        كل المنتجات
      </Link>
      <ProductView key={product.id} slug={slug} product={product} currency={shop.currency} />
    </div>
  );
}
