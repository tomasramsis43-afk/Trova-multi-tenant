import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { OrderView } from '../../../../../components/storefront/order-view';
import { isUuid } from '../../../../../lib/storefront/safe';

export const metadata: Metadata = {
  title: 'متابعة الطلب',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function OrderPage({
  params,
}: {
  params: Promise<{ slug: string; key: string }>;
}) {
  const { slug, key } = await params;
  if (!isUuid(key)) notFound();
  return (
    <div className="st-section st-wrap">
      <OrderView slug={slug} orderKey={key} />
    </div>
  );
}
