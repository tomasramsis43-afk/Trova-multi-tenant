'use client';

import { use } from 'react';
import { SCHOOL, type Certificate } from '../../../../../components/school/data';
import { CertificatePaper } from '../../../../../components/school/papers';
import { Pending, useLoad } from '../../../../../components/purchases/common';
import { api } from '../../../../../lib/api';
import { tr } from '../../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../../lib/messages/school';

export default function CertificatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const data = useLoad(() => api<Certificate>(`${SCHOOL}/certificates/${id}`), id, SCHOOL_ERRORS);
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  return (
    <>
      <div className="t-ph">
        <h1>
          {tr('الشهادة')}: {data.data.student}
        </h1>
        <div className="t-row t-push">
          <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
            {tr('طباعة')}
          </button>
        </div>
      </div>
      <section className="t-panel t-panel-b">
        <p>{tr('اضغط «طباعة» لطباعة الورقة أو حفظها ملف PDF.')}</p>
        {data.data.total ? (
          <p>
            {tr('المجموع')}: <span dir="ltr">{data.data.total.percent}%</span>{' '}
            {data.data.total.mark}
          </p>
        ) : (
          <p>{tr('لا توجد درجات بعد')}</p>
        )}
      </section>
      <CertificatePaper c={data.data} />
    </>
  );
}
