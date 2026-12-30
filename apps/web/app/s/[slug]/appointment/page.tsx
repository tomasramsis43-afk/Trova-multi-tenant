import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppointmentForm } from '../../../../components/storefront/appointment-form';
import { getSite, publicGet } from '../../../../lib/storefront/server';
import type { AppointmentChoices } from '../../../../lib/storefront/types';

export const metadata: Metadata = { title: 'طلب موعد' };

export default async function AppointmentPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const site = await getSite(slug);
  // Missing on an older server, and false while the clinic takes no requests.
  if (!site.appointments) notFound();
  const choices = await publicGet<AppointmentChoices>(slug, '/appointments');
  return (
    <section className="st-section st-wrap st-narrow" aria-labelledby="st-appointment">
      <h1 className="st-h1" id="st-appointment">
        طلب موعد
      </h1>
      <p>
        هذا <b>طلب</b> وليس موعدًا مؤكدًا. سنتواصل معك لتأكيد اليوم والساعة.
      </p>
      <p>
        يطّلع على ما تكتبه موظفو {site.name} المسؤولون عن المواعيد فقط. لا تكتب أعراضًا أو أي معلومات
        طبية.
      </p>
      <AppointmentForm slug={slug} choices={choices} />
    </section>
  );
}
