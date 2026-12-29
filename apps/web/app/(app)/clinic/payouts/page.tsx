'use client';

import Link from 'next/link';
import { money, PAY, type PayoutRow } from '../../../../components/clinic/payout-data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { PAYOUT_ERRORS } from '../../../../lib/messages/clinic';

export default function ClinicPayoutsPage() {
  const list = useLoad(() => api<{ rows: PayoutRow[] }>(PAY), '', PAYOUT_ERRORS);
  const rows = list.data?.rows;
  return (
    <>
      <div className="t-ph">
        <h1>{tr('مستحقات الأطباء')}</h1>
      </div>
      <p className="t-muted">
        {tr(
          'نصيب الطبيب من خدماته المفوترة حسب قواعده. رسوم الكشف والتحاليل والإقامة المفوترة قبل تفعيل هذه الشاشة لا تدخل في الحساب.',
        )}
      </p>
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : !rows.length ? (
        <Empty title={tr('لا يوجد كشف حساب لعرضه')} icon="info" />
      ) : (
        <section className="t-panel">
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('الطبيب')}</th>
                  <th>{tr('لم يُسوَّ بعد')}</th>
                  <th>{tr('الرصيد المستحق')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.providerId}>
                    <td data-label={tr('الطبيب')} className="c-title">
                      <Link href={`/clinic/payouts/${r.providerId}`}>{r.name}</Link>
                    </td>
                    <td data-label={tr('لم يُسوَّ بعد')}>
                      <bdi dir="ltr">{money(r.pending)}</bdi>
                    </td>
                    <td data-label={tr('الرصيد المستحق')}>
                      <bdi dir="ltr">{money(r.balance)}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
