import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BookingForm } from '../../../../components/storefront/booking-form';
import { getSite, publicGet } from '../../../../lib/storefront/server';
import type { BookingChoices } from '../../../../lib/storefront/types';

export const metadata: Metadata = { title: 'احجز' };

export default async function BookingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const site = await getSite(slug);
  // Missing on an older server, and false while the hotel takes no requests.
  if (!site.booking) notFound();
  const choices = await publicGet<BookingChoices>(slug, '/booking');
  return (
    <section className="st-section st-wrap st-narrow" aria-labelledby="st-booking">
      <h1 className="st-h1" id="st-booking">
        احجز
      </h1>
      <p>
        هذا <b>طلب</b> وليس حجزًا مؤكدًا. سنتواصل معك لتأكيده.
      </p>
      <p>يطّلع على ما تكتبه موظفو {site.name} المسؤولون عن الحجز فقط.</p>
      <BookingForm slug={slug} initial={choices} />
    </section>
  );
}
