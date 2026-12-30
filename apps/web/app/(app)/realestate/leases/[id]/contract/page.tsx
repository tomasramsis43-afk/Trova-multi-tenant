'use client';

import Link from 'next/link';
import { use } from 'react';
import { RE, type Lease } from '../../../../../../components/real-estate/data';
import { LeasePaper } from '../../../../../../components/real-estate/papers';
import { Pending, useLoad } from '../../../../../../components/purchases/common';
import { api } from '../../../../../../lib/api';
import { tr } from '../../../../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../../../../lib/messages/real-estate';

export default function ContractPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const data = useLoad(
    async () => {
      const [lease, settings] = await Promise.all([
        api<Lease>(`${RE}/leases/${id}`),
        api<{ contractTerms: string | null }>(`${RE}/contract-terms`),
      ]);
      return { lease, terms: settings.contractTerms };
    },
    id,
    REAL_ESTATE_ERRORS,
  );
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { lease, terms } = data.data;
  return (
    <>
      <div className="t-ph">
        <h1>
          {tr('عقد الإيجار')} <span dir="ltr">{lease.number}</span>
        </h1>
        <div className="t-row t-push">
          <Link href={`/realestate/leases/${id}`} className="t-btn t-btn-ghost">
            {tr('العقد')}
          </Link>
          <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
            {tr('طباعة', undefined, 'action')}
          </button>
        </div>
      </div>
      <section className="t-panel t-panel-b">
        <p>
          {lease.tenant} · {lease.property} - {lease.unit}
        </p>
        <p>{tr('اضغط «طباعة» لطباعة العقد أو حفظه ملف PDF. تُعدَّل الشروط العامة من شاشة العقود.')}</p>
      </section>
      <LeasePaper lease={lease} terms={terms} />
    </>
  );
}
