'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { PlanPaper } from '../../../../../components/sales/installment-paper';
import { CollectDialog } from '../../../../../components/sales/installment-collect';
import { Messages, useLoad, useMoney } from '../../../../../components/sales/common';
import { PLANS, type Plan } from '../../../../../components/sales/installment-data';
import { Alert, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

export default function InstallmentPlanPage() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const { money } = useMoney();
  const data = useLoad(() => api<Plan>(`${PLANS}/${id}`), id);
  const [collecting, setCollecting] = useState(false);
  const plan = data.data;

  if (!plan) return data.error ? <Alert tone="bad" title={data.error} /> : <Loading />;
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{plan.customer}</h1>
          <p className="t-muted">
            <Link href={`/sales/invoices/${plan.invoiceId}`}>{plan.number}</Link>
            {plan.phone ? ` · ${plan.phone}` : ''}
          </p>
        </div>
        <div className="t-row t-push">
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            {tr('طباعة العقد')}
          </button>
          {can(access, 'sales.receipts.create') && !plan.cancelled && Number(plan.open) > 0 ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setCollecting(true)}
            >
              {tr('تحصيل')}
            </button>
          ) : null}
        </div>
      </div>
      <Messages error={data.error} />
      {plan.cancelled ? (
        <Alert tone="info" title={tr('أُلغيت الفاتورة بإشعار دائن، ولا يستحق شيء بعد الآن.')} />
      ) : null}
      <section className="t-panel">
        <div className="t-panel-b t-row" style={{ flexWrap: 'wrap', gap: 24 }}>
          {(
            [
              [tr('الإجمالي'), plan.price],
              [tr('المدفوع'), plan.paid],
              [tr('المتبقي'), plan.open],
              [tr('المتأخر'), plan.overdue],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <span className="t-sub">{label}</span>
              <b className="t-num">{money(value)}</b>
            </div>
          ))}
        </div>
      </section>
      <section className="t-panel">
        <div className="t-panel-h">{tr('جدول الأقساط')}</div>
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('القسط')}</th>
                <th>{tr('الاستحقاق')}</th>
                <th className="n">{tr('المبلغ')}</th>
                <th className="n">{tr('المدفوع')}</th>
              </tr>
            </thead>
            <tbody>
              {plan.installments.map((r) => (
                <tr key={r.id}>
                  <td data-label={tr('القسط')}>{r.seq}</td>
                  <td data-label={tr('الاستحقاق')}>{formatDate(r.dueDate)}</td>
                  <td data-label={tr('المبلغ')} className="n t-num">
                    {money(r.amount)}
                  </td>
                  <td data-label={tr('المدفوع')} className="n t-num">
                    {money(r.paid)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {plan.guarantorName || plan.notes ? (
        <section className="t-panel">
          <div className="t-panel-b">
            {plan.guarantorName ? (
              <p>
                {tr('الكفيل')}: {plan.guarantorName}
                {plan.guarantorPhone ? ` · ${plan.guarantorPhone}` : ''}
                {plan.guarantorIdNo ? ` · ${plan.guarantorIdNo}` : ''}
              </p>
            ) : null}
            {plan.notes ? <p>{plan.notes}</p> : null}
          </div>
        </section>
      ) : null}
      <PlanPaper plan={plan} />
      {collecting ? (
        <CollectDialog
          planId={plan.id}
          open={plan.open}
          initial={plan.nextAmount ?? plan.open}
          onClose={() => setCollecting(false)}
          onDone={() => {
            setCollecting(false);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
