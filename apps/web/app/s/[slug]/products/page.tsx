import type { Metadata } from 'next';
import { Catalog } from '../../../../components/storefront/catalog';
import { ClosedShop } from '../../../../components/storefront/states';
import { productQuery, SORTS } from '../../../../lib/storefront/query';
import { isUuid } from '../../../../lib/storefront/safe';
import { getSite, publicGet } from '../../../../lib/storefront/server';
import type { PublicProduct } from '../../../../lib/storefront/types';

export const metadata: Metadata = { title: 'المنتجات' };

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function ProductsPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const query = await searchParams;
  const one = (k: string) => (typeof query[k] === 'string' ? (query[k] as string) : '');
  const { shop } = await getSite(slug);
  if (!shop) return <ClosedShop slug={slug} />;
  const filters = {
    category: isUuid(one('category')) ? one('category') : '',
    q: one('q').trim().slice(0, 80),
    sort: SORTS.some(([v]) => v === one('sort')) ? one('sort') : 'position',
  };
  const list = await publicGet<{ rows: PublicProduct[]; total: number }>(
    slug,
    `/products${productQuery(filters)}`,
  );
  return (
    <div className="st-section st-wrap">
      <h1 className="st-h1">المنتجات</h1>
      <Catalog
        key={productQuery(filters)}
        slug={slug}
        currency={shop.currency}
        categories={shop.categories}
        filters={filters}
        initial={list.rows}
        total={list.total}
      />
    </div>
  );
}
