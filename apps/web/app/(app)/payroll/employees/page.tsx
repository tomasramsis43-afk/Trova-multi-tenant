'use client';

import { isZero } from '@trova/money';
import Link from 'next/link';
import { PAY, SCHEME, type PayRow } from '../../../../components/hr/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { useMoney } from '../../../../components/sales/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { PAYROLL_WORDING } from '../../../../lib/messages/hr';

export default function PayPage() {
  const { money } = useMoney();
  const list = useLoad(() => api<PayRow[]>(PAY), '', PAYROLL_WORDING);
  // Gone and settled people stay out of the way; their pay is still reached from their file.
  const rows = list.data?.filter((r) => !r.settlementId || !isZero(r.owes));
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>الأجور والسلف</h1>
          <p className="t-muted">افتح الموظف لتحديد راتبه وتأميناته، أو صرف سلفة، أو تصفيته.</p>
        </div>
      </div>
      <section className="t-panel">
        {!rows ? (
          <Pending error={list.error} retry={list.reload} />
        ) : rows.length === 0 ? (
          <Empty title="لا يوجد موظفون بعد" icon="info">
            أضف الموظفين من شاشة «الموظفون» أولًا.
          </Empty>
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرقم</th>
                  <th>الاسم</th>
                  <th>القسم</th>
                  <th className="n">الأجر الشهري</th>
                  <th>التأمينات</th>
                  <th className="n">سلف متبقية</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">{r.code}</td>
                    <td>
                      <Link href={`${PAGE}/${r.id}`}>{r.nameAr}</Link>{' '}
                      {r.endDate ? (
                        <span className="t-badge is-warn">
                          {r.endDate < today()
                            ? 'بانتظار التصفية'
                            : `آخر يوم ${formatDate(r.endDate)}`}
                        </span>
                      ) : null}
                      {r.payMethod === 'bank' && !r.hasIban ? (
                        <span className="t-badge">بدون آيبان</span>
                      ) : null}
                    </td>
                    <td>{r.department ?? ''}</td>
                    <td className="n t-num">
                      {r.wage ? money(r.wage) : <span className="t-badge is-warn">لم يُحدد</span>}
                    </td>
                    <td>
                      {r.insuranceScheme ? (
                        SCHEME[r.insuranceScheme]
                      ) : (
                        <span className="t-badge is-warn">لم تُحدد</span>
                      )}
                    </td>
                    <td className="n t-num">{isZero(r.owes) ? '—' : money(r.owes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

const PAGE = '/payroll/employees';
