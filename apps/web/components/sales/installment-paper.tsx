'use client';

// Printed for the buyer and the guarantor: always in Arabic.
import { formatDate } from '../../lib/format';
import { A4Document } from '../print/a4-document';
import { useMoney } from './common';
import type { Plan } from './installment-data';

/** The sheet the buyer and the guarantor sign: what was sold, and when each part is due. */
export function PlanPaper({ plan }: { plan: Plan }) {
  const { money } = useMoney();
  return (
    <A4Document
      title="عقد بيع بالتقسيط"
      number={plan.number}
      warning={null}
      dates={[['التاريخ', plan.date]]}
      customer={{ nameAr: plan.customer, vatNumber: null, address: null }}
      partyLabel="المشتري"
      lines={[]}
      totals={{ netTotal: '0', taxTotal: '0', total: '0' }}
      notes={[]}
      body={
        <>
          <p>
            اشترى المشتري بموجب الفاتورة {plan.number} بمبلغ إجمالي {money(plan.price)}، ودفع مقدمًا{' '}
            {money(plan.downPayment)}، ويلتزم بسداد الباقي في المواعيد التالية.
          </p>
          <table className="a4-lines">
            <thead>
              <tr>
                <th>القسط</th>
                <th>الاستحقاق</th>
                <th className="n">المبلغ</th>
              </tr>
            </thead>
            <tbody>
              {plan.installments.map((r) => (
                <tr key={r.id}>
                  <td>{r.seq}</td>
                  <td>{formatDate(r.dueDate)}</td>
                  <td className="n">{money(r.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan.guarantorName ? (
            <p>
              الكفيل: {plan.guarantorName}
              {plan.guarantorIdNo ? `، هوية ${plan.guarantorIdNo}` : ''}
              {plan.guarantorPhone ? `، جوال ${plan.guarantorPhone}` : ''}
            </p>
          ) : null}
          <table className="a4-lines" style={{ marginTop: '14mm' }}>
            <tbody>
              <tr>
                <td>توقيع المشتري: ....................</td>
                <td>توقيع الكفيل: ....................</td>
                <td>توقيع البائع: ....................</td>
              </tr>
            </tbody>
          </table>
        </>
      }
    />
  );
}
