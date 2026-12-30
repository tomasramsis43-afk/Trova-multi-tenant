'use client';

import { formatDate } from '../../lib/format';
import { A4Document } from '../print/a4-document';
import { qtyText, useMoney } from '../sales/common';
import type { Statement } from './data';

const noTotals = { netTotal: '0', taxTotal: '0', total: '0' };

const party = (s: Statement) => ({ nameAr: s.guest, vatNumber: null, address: s.phone });

function Lines({ s }: { s: Statement }) {
  const { money } = useMoney();
  return (
    <table className="a4-lines">
      <thead>
        <tr>
          <th className="a4-item">البيان</th>
          <th className="n">الكمية</th>
          <th className="n">السعر</th>
          <th className="n">الإجمالي</th>
        </tr>
      </thead>
      <tbody>
        {s.lines.map((l, i) => (
          <tr key={i}>
            <td>{l.description}</td>
            <td className="n">{qtyText(l.qty)}</td>
            <td className="n">{money(l.unitPrice)}</td>
            <td className="n">{money(l.total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What the guest receives when they book. */
export function ConfirmationPaper({ s }: { s: Statement }) {
  const { money } = useMoney();
  return (
    <A4Document
      title="تأكيد حجز"
      number={s.number}
      warning={null}
      partyLabel="النزيل"
      customer={party(s)}
      dates={[
        ['تاريخ الوصول', s.arrival],
        ['تاريخ المغادرة', s.departure],
      ]}
      lines={[]}
      totals={noTotals}
      notes={[]}
      body={
        <>
          <p>
            الغرفة: {s.room}، {s.type}
            {s.adults + s.children ? `، عدد الأشخاص: ${s.adults + s.children}` : ''}
          </p>
          <Lines s={s} />
          <p>
            الإجمالي شامل الضريبة: {money(s.total)}
            <br />
            المدفوع: {money(s.paid)}
            <br />
            المتبقي: {money(s.balance)}
          </p>
          <p>يرجى إحضار الهوية عند الوصول.</p>
        </>
      }
    />
  );
}

/** The guest's account: what was charged, what was paid and what is left. */
export function StatementPaper({ s }: { s: Statement }) {
  const { money } = useMoney();
  return (
    <A4Document
      title="كشف حساب نزيل"
      number={s.number}
      warning={s.status === 'cancelled' || s.status === 'no_show' ? 'حجز ملغى' : null}
      partyLabel="النزيل"
      customer={party(s)}
      dates={[
        ['تاريخ الوصول', s.arrival],
        ['تاريخ المغادرة', s.departure],
        ['تاريخ الكشف', s.today],
      ]}
      lines={[]}
      totals={noTotals}
      notes={[]}
      body={
        <>
          <p>
            الغرفة: {s.room}، {s.type}
            {s.invoiceNumber ? `، رقم الفاتورة: ${s.invoiceNumber}` : ''}
          </p>
          <Lines s={s} />
          {s.payments.length ? (
            <table className="a4-lines">
              <thead>
                <tr>
                  <th className="a4-item">سند القبض</th>
                  <th>التاريخ</th>
                  <th className="n">المبلغ</th>
                </tr>
              </thead>
              <tbody>
                {s.payments.map((p) => (
                  <tr key={p.number}>
                    <td>{p.number}</td>
                    <td>{formatDate(p.date)}</td>
                    <td className="n">{money(p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <p>
            الإجمالي: {money(s.total)}
            <br />
            المدفوع: {money(s.paid)}
            <br />
            المتبقي: {money(s.balance)}
          </p>
        </>
      }
    />
  );
}
