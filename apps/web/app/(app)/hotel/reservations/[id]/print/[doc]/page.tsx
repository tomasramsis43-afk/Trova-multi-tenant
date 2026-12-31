'use client';

import Link from 'next/link';
import { notFound, useParams } from 'next/navigation';
import { HOTEL, type Statement } from '../../../../../../../components/hotel/data';
import { ConfirmationPaper, StatementPaper } from '../../../../../../../components/hotel/papers';
import { Pending, useLoad } from '../../../../../../../components/purchases/common';
import { api } from '../../../../../../../lib/api';
import { formatAmount } from '../../../../../../../lib/format';
import { tr } from '../../../../../../../lib/i18n';
import { HOTEL_ERRORS } from '../../../../../../../lib/messages/hotel';

export default function StayPrintPage() {
  const { id, doc } = useParams<{ id: string; doc: string }>();
  const data = useLoad(
    () => api<Statement>(`${HOTEL}/reservations/${id}/statement`),
    id,
    HOTEL_ERRORS,
  );
  if (doc !== 'confirmation' && doc !== 'statement') notFound();
  const s = data.data;
  if (!s) return <Pending error={data.error} retry={data.reload} />;
  const title = doc === 'confirmation' ? tr('تأكيد الحجز') : tr('كشف الحساب');
  return (
    <>
      <div className="t-ph">
        <h1>
          {title}: {s.number}
        </h1>
        <div className="t-row t-push">
          <Link href={`/hotel/reservations/${id}`} className="t-btn t-btn-ghost">
            {tr('الحجز')}
          </Link>
          <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
            {tr('طباعة')}
          </button>
        </div>
      </div>
      <section className="t-panel t-panel-b">
        <p>{tr('اضغط «طباعة» لطباعة الورقة أو حفظها ملف PDF.')}</p>
        <p>
          {s.guest} · {tr('الإجمالي')} {formatAmount(s.total)} ·{' '}
          {tr('المتبقي {amount}', {
            amount: formatAmount(s.balance),
          })}
        </p>
      </section>
      {doc === 'confirmation' ? <ConfirmationPaper s={s} /> : <StatementPaper s={s} />}
    </>
  );
}
