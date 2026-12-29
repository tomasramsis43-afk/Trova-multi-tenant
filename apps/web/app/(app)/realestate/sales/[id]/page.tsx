'use client';

import Link from 'next/link';
import { sub } from '@trova/money';
import { use, useState } from 'react';
import { MoneyDialog } from '../../../../../components/real-estate/collect-dialog';
import { RE, type Options, type Sale } from '../../../../../components/real-estate/data';
import { Pending, useLoad } from '../../../../../components/purchases/common';
import { api } from '../../../../../lib/api';
import { formatAmount, formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../../../lib/messages/real-estate';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

export default function SalePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { access } = useSession();
  const collect = access.subscription.writable && can(access, 'realestate.collect');
  const [open, setOpen] = useState<Sale['installments'][number] | null>(null);
  const data = useLoad(
    async () => ({
      sale: await api<Sale>(`${RE}/sales/${id}`),
      options: collect ? await api<Options>(`${RE}/options`) : null,
    }),
    id,
    REAL_ESTATE_ERRORS,
  );
  const s = data.data?.sale;

  return (
    <>
      <div className="t-ph">
        <h1>{s ? tr('عقد بيع {number}', { number: s.number }) : tr('بيع الوحدات')}</h1>
        <div className="t-row t-push">
          <Link href="/realestate/sales" className="t-btn t-btn-ghost">
            {tr('بيع الوحدات')}
          </Link>
          {s && can(access, 'sales.invoices.view') ? (
            <Link href={`/sales/invoices/${s.invoiceId}`} className="t-btn t-btn-ghost">
              {tr('الفاتورة')}
            </Link>
          ) : null}
        </div>
      </div>
      {!s ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <section className="t-panel t-panel-b">
          <p>
            {s.buyer} · {s.property} - {s.unit} · {formatDate(s.date)}
          </p>
          <p>
            {tr('السعر {price}، المحصل {paid}', {
              price: formatAmount(s.price),
              paid: formatAmount(s.paid),
            })}
            {s.cancelled ? <span className="t-badge is-bad">{tr('ملغي')}</span> : null}
          </p>
          {Number(s.credited) > 0 ? (
            <p>{tr('إشعارات دائنة: {amount}', { amount: formatAmount(s.credited) })}</p>
          ) : null}
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('القسط')}</th>
                  <th>{tr('الاستحقاق')}</th>
                  <th>{tr('المبلغ')}</th>
                  <th>{tr('المتبقي')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {s.installments.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('القسط')} className="c-title">
                      {r.seq}
                    </td>
                    <td data-label={tr('الاستحقاق')} className="t-num">
                      {formatDate(r.dueDate)}
                    </td>
                    <td data-label={tr('المبلغ')} className="t-num">
                      {formatAmount(r.amount)}
                    </td>
                    <td data-label={tr('المتبقي')} className="t-num">
                      {formatAmount(sub(r.amount, r.paid))}
                    </td>
                    <td>
                      {collect && !s.cancelled && Number(sub(r.amount, r.paid)) > 0 ? (
                        <button
                          type="button"
                          className="t-btn t-btn-secondary t-btn-sm"
                          onClick={() => setOpen(r)}
                        >
                          {tr('تحصيل')}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {open && s && data.data?.options ? (
        <MoneyDialog
          title={tr('تحصيل من {name}', { name: s.buyer })}
          branchId={s.branchId}
          options={data.data.options}
          initial={sub(open.amount, open.paid)}
          path={`installments/${open.id}/collect`}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
