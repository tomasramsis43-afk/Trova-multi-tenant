'use client';

import Link from 'next/link';
import { useState } from 'react';
import { LEAVE_TYPE, monthOk, monthText, span, type Leave } from '../../../../components/hr/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { today } from '../../../../lib/ledger';
import { PAYROLL_WORDING } from '../../../../lib/messages/hr';
import { tr } from '../../../../lib/i18n';

type Row = Leave & {
  employee: { id: string; code: string; nameAr: string; department: string | null };
};

export default function LeavesPage() {
  const [month, setMonth] = useState(today().slice(0, 7));
  const [y, m] = month.split('-').map(Number);
  const last = monthOk(month) ? new Date(Date.UTC(y!, m!, 0)).getUTCDate() : 0;
  const list = useLoad(
    async () => ({
      month,
      rows: last ? await api<Row[]>(`/v1/hr/leaves?from=${month}-01&to=${month}-${last}`) : [],
    }),
    month,
    PAYROLL_WORDING,
  );
  const rows = list.data?.month === month ? list.data.rows : null;
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الإجازات')}</h1>
          <p className="t-muted">{tr('من في إجازة خلال الشهر. تسجيل الإجازة من صفحة الموظف.')}</p>
        </div>
      </div>
      <section className="t-panel">
        <div className="t-panel-b t-row">
          <Field
            label={tr('الشهر')}
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </div>
        {!rows ? (
          <Pending error={list.error} retry={list.reload} />
        ) : rows.length === 0 ? (
          <Empty
            title={
              last ? tr('لا توجد إجازات في {month}', { month: monthText(month) }) : tr('اختر الشهر')
            }
            icon="info"
          />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الموظف')}</th>
                  <th>{tr('القسم')}</th>
                  <th>{tr('النوع')}</th>
                  <th>{tr('المدة')}</th>
                  <th className="n">{tr('الأيام')}</th>
                  <th>{tr('ملاحظة')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <Link href={`/hr/${l.employee.id}`}>{l.employee.nameAr}</Link>
                    </td>
                    <td>{l.employee.department ?? ''}</td>
                    <td>{tr(LEAVE_TYPE[l.type])}</td>
                    <td>{span(l.startDate, l.endDate)}</td>
                    <td className="n t-num">{l.days}</td>
                    <td>{l.notes ?? ''}</td>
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
