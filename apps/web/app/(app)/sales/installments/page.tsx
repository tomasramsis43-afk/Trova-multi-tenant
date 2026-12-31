'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CollectDialog } from '../../../../components/sales/installment-collect';
import { Messages, useLoad, useMoney } from '../../../../components/sales/common';
import { PLANS, type DueRow, type Plan } from '../../../../components/sales/installment-data';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function InstallmentsPage() {
  const { access } = useSession();
  const { money } = useMoney();
  const receives = can(access, 'sales.receipts.create');
  const data = useLoad(async () => {
    const [plans, due] = await Promise.all([
      api<Plan[]>(PLANS),
      api<DueRow[]>(`${PLANS}/due?days=7`),
    ]);
    return { plans, due };
  }, 'installments');
  const [collecting, setCollecting] = useState<Plan | null>(null);
  const plans = data.data?.plans;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('البيع بالتقسيط')}</h1>
          <p className="t-muted">
            {tr('يبدأ البيع بالتقسيط من فاتورة مبيعات مسودة بزر «بيع بالتقسيط».')}
          </p>
        </div>
      </div>
      <Messages error={data.error} />
      {!data.data ? (
        data.error ? null : (
          <Loading />
        )
      ) : (
        <>
          {data.data.due.length ? (
            <section className="t-panel">
              <div className="t-panel-h">{tr('المستحق خلال 7 أيام والمتأخر')}</div>
              <div className="t-tablewrap">
                <table className="t-table t-cardlist">
                  <thead>
                    <tr>
                      <th>{tr('العميل')}</th>
                      <th>{tr('الفاتورة')}</th>
                      <th>{tr('الاستحقاق')}</th>
                      <th className="n">{tr('المتبقي من القسط')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.data.due.map((d) => (
                      <tr key={d.id}>
                        <td className="c-title">
                          {d.customer}
                          {d.phone ? <span className="t-sub t-num">{d.phone}</span> : null}
                        </td>
                        <td data-label={tr('الفاتورة')}>
                          <Link href={`/sales/installments/${d.planId}`}>{d.number}</Link>
                        </td>
                        <td data-label={tr('الاستحقاق')}>
                          {formatDate(d.dueDate)}{' '}
                          {d.overdue ? <span className="t-badge is-bad">{tr('متأخر')}</span> : null}
                        </td>
                        <td data-label={tr('المتبقي من القسط')} className="n t-num">
                          {money(d.open)}
                        </td>
                        <td>
                          {receives ? (
                            <button
                              type="button"
                              className="t-btn t-btn-secondary t-btn-sm"
                              onClick={() =>
                                setCollecting(plans!.find((p) => p.id === d.planId) ?? null)
                              }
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
          ) : null}
          <section className="t-panel">
            <div className="t-panel-h">{tr('عقود التقسيط')}</div>
            {plans!.length === 0 ? (
              <Empty title={tr('لا توجد عقود تقسيط بعد')} icon="info" />
            ) : (
              <div className="t-tablewrap">
                <table className="t-table t-cardlist">
                  <thead>
                    <tr>
                      <th>{tr('العميل')}</th>
                      <th>{tr('الفاتورة')}</th>
                      <th className="n">{tr('الإجمالي')}</th>
                      <th className="n">{tr('المتبقي')}</th>
                      <th className="n">{tr('المتأخر')}</th>
                      <th>{tr('القسط القادم')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plans!.map((p) => (
                      <tr key={p.id}>
                        <td className="c-title">{p.customer}</td>
                        <td data-label={tr('الفاتورة')}>
                          <Link href={`/sales/installments/${p.id}`}>{p.number}</Link>
                          {p.cancelled ? <span className="t-badge">{tr('ملغى')}</span> : null}
                        </td>
                        <td data-label={tr('الإجمالي')} className="n t-num">
                          {money(p.price)}
                        </td>
                        <td data-label={tr('المتبقي')} className="n t-num">
                          {money(p.open)}
                        </td>
                        <td data-label={tr('المتأخر')} className="n t-num">
                          {Number(p.overdue) > 0 ? money(p.overdue) : ''}
                        </td>
                        <td data-label={tr('القسط القادم')}>
                          {p.nextDue ? formatDate(p.nextDue) : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {collecting ? (
        <CollectDialog
          planId={collecting.id}
          open={collecting.open}
          initial={collecting.nextAmount ?? collecting.open}
          onClose={() => setCollecting(null)}
          onDone={() => {
            setCollecting(null);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
