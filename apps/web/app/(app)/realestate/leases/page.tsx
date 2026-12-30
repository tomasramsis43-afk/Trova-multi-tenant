'use client';

import Link from 'next/link';
import { useState } from 'react';
import { TermsDialog } from '../../../../components/real-estate/lease-changes';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { FREQUENCIES, RE, type LeaseRow } from '../../../../components/real-estate/data';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../../lib/messages/real-estate';
import { canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function LeasesPage() {
  const [status, setStatus] = useState<'active' | 'ended'>('active');
  const { access } = useSession();
  const manage = access.subscription.writable && canCompany(access, 'realestate.leases.manage');
  const [terms, setTerms] = useState<{ contractTerms: string | null } | null>(null);
  const list = useLoad(
    () => api<LeaseRow[]>(`${RE}/leases?status=${status}`),
    status,
    REAL_ESTATE_ERRORS,
  );
  return (
    <>
      <div className="t-ph">
        <h1>{tr('عقود الإيجار')}</h1>
        <div className="t-row t-push">
          <Link href="/realestate" className="t-btn t-btn-ghost">
            {tr('العقارات')}
          </Link>
          {manage ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() =>
                void api<{ contractTerms: string | null }>(`${RE}/contract-terms`).then(setTerms)
              }
            >
              {tr('شروط العقد')}
            </button>
          ) : null}
        </div>
      </div>
      <div className="t-row" role="group" aria-label={tr('الحالة')}>
        {(['active', 'ended'] as const).map((s) => (
          <button
            type="button"
            key={s}
            className={`t-btn t-btn-sm ${status === s ? 't-btn-secondary' : 't-btn-ghost'}`}
            aria-pressed={status === s}
            onClick={() => setStatus(s)}
          >
            {s === 'active' ? tr('سارية') : tr('منتهية')}
          </button>
        ))}
      </div>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : list.data.length === 0 ? (
        <Empty title={tr('لا توجد عقود هنا')} />
      ) : (
        <section className="t-panel">
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('العقد')}</th>
                  <th>{tr('المستأجر')}</th>
                  <th>{tr('الوحدة')}</th>
                  <th>{tr('المدة')}</th>
                  <th>{tr('الدفعة')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((l) => (
                  <tr key={l.id}>
                    <td data-label={tr('العقد')} className="c-title" dir="ltr">
                      <Link href={`/realestate/leases/${l.id}`}>{l.number}</Link>
                    </td>
                    <td data-label={tr('المستأجر')}>{l.tenant}</td>
                    <td data-label={tr('الوحدة')}>
                      {l.property} - {l.unit}
                    </td>
                    <td data-label={tr('المدة')} className="t-num">
                      {formatDate(l.startDate)} {tr('إلى')} {formatDate(l.endDate)}
                    </td>
                    <td data-label={tr('الدفعة')} className="t-num">
                      {formatAmount(l.amount)}{' '}
                      {tr(FREQUENCIES[l.frequencyMonths as keyof typeof FREQUENCIES])}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {terms ? (
        <TermsDialog
          terms={terms.contractTerms}
          onClose={() => setTerms(null)}
          onSaved={() => setTerms(null)}
        />
      ) : null}
    </>
  );
}
