'use client';

import Link from 'next/link';
import { use } from 'react';
import { FLEET, type Rental } from '../../../../../../components/fleet/data';
import { RentalPaper } from '../../../../../../components/fleet/paper';
import { Pending, useLoad } from '../../../../../../components/purchases/common';
import { api } from '../../../../../../lib/api';
import { tr } from '../../../../../../lib/i18n';
import { FLEET_ERRORS } from '../../../../../../lib/messages/fleet';

export default function RentalContractPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const data = useLoad(
    async () => {
      const [rental, settings] = await Promise.all([
        api<Rental>(`${FLEET}/rentals/${id}`),
        api<{ rentalTerms: string | null }>(`${FLEET}/rental-terms`),
      ]);
      return { rental, terms: settings.rentalTerms };
    },
    id,
    FLEET_ERRORS,
  );
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { rental, terms } = data.data;
  return (
    <>
      <div className="t-ph">
        <h1>
          {tr('عقد التأجير')} <span dir="ltr">{rental.number}</span>
        </h1>
        <div className="t-row t-push">
          <Link href={`/fleet/rentals/${id}`} className="t-btn t-btn-ghost">
            {tr('التأجير')}
          </Link>
          <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
            {tr('طباعة', undefined, 'action')}
          </button>
        </div>
      </div>
      <section className="t-panel t-panel-b">
        <p>
          {rental.customer} · {rental.plate}
        </p>
        <p>
          {tr('اضغط «طباعة» لطباعة العقد أو حفظه ملف PDF. تُعدَّل الشروط العامة من شاشة التأجير.')}
        </p>
      </section>
      <RentalPaper rental={rental} terms={terms} />
    </>
  );
}
