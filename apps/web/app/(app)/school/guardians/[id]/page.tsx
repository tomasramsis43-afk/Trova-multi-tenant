'use client';

import Link from 'next/link';
import { use } from 'react';
import { SCHOOL, type Family } from '../../../../../components/school/data';
import { FamilyPaper } from '../../../../../components/school/papers';
import { Pending, useLoad } from '../../../../../components/purchases/common';
import { api } from '../../../../../lib/api';
import { formatAmount } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../../lib/messages/school';

/** One guardian's children together. */
export default function GuardianPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const data = useLoad(() => api<Family>(`${SCHOOL}/guardians/${id}`), id, SCHOOL_ERRORS);
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const f = data.data;
  return (
    <>
      <div className="t-ph">
        <h1>{f.name}</h1>
        <div className="t-row t-push">
          <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
            {tr('طباعة')}
          </button>
        </div>
      </div>
      <p>
        {f.phone ? (
          <a href={`tel:${f.phone}`} dir="ltr">
            {f.phone}
          </a>
        ) : null}{' '}
        {tr('المتبقي')}: <span className="t-num">{formatAmount(f.totals.open)}</span>
      </p>
      <section className="t-panel t-panel-b">
        <ul>
          {f.enrollments.map((e) => (
            <li key={e.id} className="t-row">
              <Link href={`/school/students/${e.studentId}`}>{e.student}</Link>
              <span>{e.group}</span>
              <Link
                className="t-btn t-btn-ghost t-btn-sm t-push"
                href={`/school/enrollments/${e.id}`}
              >
                {tr('الرسوم والأقساط')}
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <FamilyPaper f={f} />
    </>
  );
}
