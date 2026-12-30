'use client';

import Link from 'next/link';
import { add } from '@trova/money';
import { useState } from 'react';
import { MoneyDialog } from '../../../../components/real-estate/collect-dialog';
import { RE, type DueRow, type Options } from '../../../../components/real-estate/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { waLink } from '../../../../components/site-admin/data';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../../lib/messages/real-estate';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const WINDOWS = [0, 30, 90];

/** Sent to the tenant, so it stays in Arabic whatever the screen's language. */
function reminder(r: DueRow, company: string): string {
  const when = r.overdue ? 'استحق' : 'يستحق'; // i18n-ignore: sent to the tenant
  return `مرحبًا ${r.tenant}، نذكّركم بمبلغ ${formatAmount(r.open)} ${when} بتاريخ ${formatDate(r.dueDate)} عن ${r.property} - ${r.unit}. ${company}`; // i18n-ignore
}

export default function DuePage() {
  const { access } = useSession();
  const collect = access.subscription.writable && can(access, 'realestate.collect');
  const [days, setDays] = useState(30);
  const [open, setOpen] = useState<DueRow | null>(null);
  const list = useLoad(
    async () => ({
      rows: await api<DueRow[]>(`${RE}/due?days=${days}`),
      options: collect ? await api<Options>(`${RE}/options`) : null,
    }),
    String(days),
    REAL_ESTATE_ERRORS,
  );
  const company = access.company.tradeName ?? access.company.legalName;
  const late = list.data?.rows.filter((r) => r.overdue) ?? [];

  return (
    <>
      <div className="t-ph">
        <h1>{tr('المستحقات')}</h1>
        <div className="t-row t-push">
          <Link href="/realestate" className="t-btn t-btn-ghost">
            {tr('العقارات')}
          </Link>
        </div>
      </div>
      <div className="t-row" role="group" aria-label={tr('المدة')}>
        {WINDOWS.map((d) => (
          <button
            type="button"
            key={d}
            className={`t-btn t-btn-sm ${days === d ? 't-btn-secondary' : 't-btn-ghost'}`}
            aria-pressed={days === d}
            onClick={() => setDays(d)}
          >
            {d === 0 ? tr('المستحق الآن') : tr('خلال {n} يوم', { n: d })}
          </button>
        ))}
      </div>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : list.data.rows.length === 0 ? (
        <Empty title={tr('لا توجد أقساط مستحقة')} icon="check" />
      ) : (
        <section className="t-panel t-panel-b">
          {late.length ? (
            <p>
              {tr('متأخر: {n} قسط بمبلغ {amount}', {
                n: late.length,
                amount: formatAmount(add('0', ...late.map((r) => r.open))),
              })}
            </p>
          ) : null}
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('العميل')}</th>
                  <th>{tr('الوحدة')}</th>
                  <th>{tr('الاستحقاق')}</th>
                  <th>{tr('المتبقي')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.data.rows.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('العميل')} className="c-title">
                      <Link
                        href={
                          r.saleId
                            ? `/realestate/sales/${r.saleId}`
                            : `/realestate/leases/${r.leaseId}`
                        }
                      >
                        {r.tenant}
                      </Link>{' '}
                      {r.phone ? (
                        <a href={`tel:${r.phone}`} dir="ltr">
                          {r.phone}
                        </a>
                      ) : null}
                    </td>
                    <td data-label={tr('الوحدة')}>
                      {r.property} - {r.unit}
                    </td>
                    <td data-label={tr('الاستحقاق')}>
                      <span className="t-num">{formatDate(r.dueDate)}</span>{' '}
                      {r.overdue ? <span className="t-badge is-bad">{tr('متأخر')}</span> : null}
                    </td>
                    <td data-label={tr('المتبقي')} className="t-num">
                      {formatAmount(r.open)}
                    </td>
                    <td>
                      {r.phone ? (
                        <a
                          className="t-btn t-btn-ghost t-btn-sm"
                          target="_blank"
                          rel="noreferrer"
                          href={`${waLink(r.phone, access.company.countryCode)}?text=${encodeURIComponent(reminder(r, company))}`}
                        >
                          {tr('تذكير واتساب')}
                        </a>
                      ) : null}
                      {collect ? (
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
      {open && list.data?.options ? (
        <MoneyDialog
          title={tr('تحصيل من {name}', { name: open.tenant })}
          branchId={open.branchId}
          options={list.data.options}
          initial={open.open}
          path={`installments/${open.id}/collect`}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}
