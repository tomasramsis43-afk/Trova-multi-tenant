import type { Metadata } from 'next';
import { CartView } from '../../../../components/storefront/cart-view';
import { ClosedShop } from '../../../../components/storefront/states';
import { getSite } from '../../../../lib/storefront/server';

export const metadata: Metadata = { title: 'السلة', robots: { index: false } };

export default async function CartPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { shop } = await getSite(slug);
  if (!shop) return <ClosedShop slug={slug} />;
  return (
    <div className="st-section st-wrap">
      <h1 className="st-h1">السلة وإتمام الطلب</h1>
      <CartView slug={slug} />
    </div>
  );
}
