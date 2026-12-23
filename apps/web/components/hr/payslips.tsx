'use client';

import { formatDate } from '../../lib/format';
import { addressLine, useSeller } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import { qtyText, useMoney } from '../sales/common';
import { ITEM, monthText, UNIT, type Run, type Slip, type SlipItem } from './data';

/** Payslips on A4, one page each. */
export function Payslips({ run, slips }: { run: Run; slips: Slip[] }) {
  const company = useSeller();
  const { money, currency } = useMoney();
  const settling = run.kind === 'settlement';
  const column = (slip: Slip, side: SlipItem['side']) =>
    slip.items
      .filter((i) => i.side === side)
      .map((i, n) => (
        <tr key={n}>
          <td>
            {ITEM[i.kind] ?? i.kind}
            {i.quantity ? ` (${qtyText(i.quantity)} ${UNIT[i.kind] ?? ''})` : ''}
          </td>
          <td className="n">{money(i.amount)}</td>
        </tr>
      ));
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      {slips.map((s) => (
        <div className="a4 a4-page" key={s.id}>
          {run.status === 'posted' ? null : (
            <div className="a4-warn">
              {run.status === 'reversed' ? 'مسير معكوس، غير صالح' : 'مسودة للمراجعة'}
            </div>
          )}
          <div className="a4-head">
            <div>
              <h2>{company.tradeName ?? company.legalName}</h2>
              {company.crNumber ? <div>السجل التجاري: {company.crNumber}</div> : null}
              {addressLine(company) ? <div>{addressLine(company)}</div> : null}
            </div>
            <div>
              <h1>{settling ? 'تصفية نهائية' : 'قسيمة راتب'}</h1>
              <div>شهر: {monthText(run.month)}</div>
              {run.number ? <div>رقم: {run.number}</div> : null}
            </div>
          </div>
          <div className="a4-parties">
            <div>
              <b>
                {s.employee.nameAr} ({s.employee.code})
              </b>
              {s.employee.jobTitle ? <div>{s.employee.jobTitle}</div> : null}
              {s.employee.department ? <div>القسم: {s.employee.department}</div> : null}
              {s.employee.nationalId ? <div>رقم الهوية: {s.employee.nationalId}</div> : null}
            </div>
            <div>
              <div>التعيين: {formatDate(s.employee.hireDate)}</div>
              {settling && s.employee.endDate ? (
                <div>آخر يوم عمل: {formatDate(s.employee.endDate)}</div>
              ) : null}
              {s.employee.pay?.iban ? <div dir="ltr">{s.employee.pay.iban}</div> : null}
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>المستحقات</th>
                <th className="n">المبلغ ({currency})</th>
              </tr>
            </thead>
            <tbody>
              {column(s, 'earning')}
              <tr>
                <td>
                  <b>إجمالي المستحقات</b>
                </td>
                <td className="n">
                  <b>{money(s.gross)}</b>
                </td>
              </tr>
            </tbody>
          </table>
          <table style={{ marginTop: '4mm' }}>
            <thead>
              <tr>
                <th>الخصومات</th>
                <th className="n">المبلغ ({currency})</th>
              </tr>
            </thead>
            <tbody>
              {column(s, 'deduction')}
              <tr>
                <td>
                  <b>إجمالي الخصومات</b>
                </td>
                <td className="n">
                  <b>{money(s.deductions)}</b>
                </td>
              </tr>
            </tbody>
          </table>
          <table className="a4-totals">
            <tbody>
              <tr>
                <td>
                  <b>الصافي ({currency})</b>
                </td>
                <td className="n">
                  <b>{money(s.net)}</b>
                </td>
              </tr>
            </tbody>
          </table>
          {s.note ? <div className="a4-memo">{s.note}</div> : null}
          <div className="a4-parties" style={{ marginTop: '12mm' }}>
            <div>توقيع الموظف: ....................</div>
            <div>اعتماد الشركة: ....................</div>
          </div>
        </div>
      ))}
    </PrintPortal>
  );
}
