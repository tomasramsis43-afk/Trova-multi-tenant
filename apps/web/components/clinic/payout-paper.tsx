'use client';

import { formatDate } from '../../lib/format';
import { A4Document } from '../print/a4-document';
import { ENTRY, KIND, money, ROLE, ruleText, type Settlement, type Statement } from './payout-data';

const NONE = { netTotal: '0', taxTotal: '0', total: '0' };

function Signatures() {
  return (
    <table className="a4-totals a4-sign">
      <tbody>
        <tr>
          <td>توقيع الطبيب</td>
          <td>توقيع المحاسب</td>
        </tr>
        <tr>
          <td style={{ height: '22mm' }} />
          <td />
        </tr>
      </tbody>
    </table>
  );
}

const doctorOf = (nameAr: string) => ({ nameAr, vatNumber: null, address: null });

/** One settlement for the doctor's signature, in Arabic whatever the screen's language. */
export function SettlementPaper({ settlement: s }: { settlement: Settlement }) {
  return (
    <A4Document
      title="تسوية مستحقات طبيب"
      number={String(s.number)}
      warning={s.reversed ? 'ملغاة' : null}
      partyLabel="الطبيب"
      customer={doctorOf(s.doctor.name)}
      dates={[['حتى تاريخ', s.until]]}
      lines={[]}
      totals={NONE}
      notes={[]}
      body={
        <>
          <table className="a4-lines">
            <thead>
              <tr>
                <th>التاريخ</th>
                <th className="a4-item">الخدمة</th>
                <th className="n">الوعاء</th>
                <th className="n">القاعدة</th>
                <th className="n">المستحق</th>
              </tr>
            </thead>
            <tbody>
              {s.lines.map((l, i) => (
                <tr key={i}>
                  <td>
                    <bdi>{formatDate(l.date)}</bdi>
                  </td>
                  <td className="a4-item">
                    {KIND[l.kind] ?? l.kind}
                    {l.service ? `: ${l.service}` : ''}
                    {ROLE[l.role] ? ` (${ROLE[l.role]})` : ''}
                    <div className="a4-sub">
                      <bdi>{l.fileNo}</bdi> · <bdi>{l.invoice}</bdi>
                      {l.patient ? ` · ${l.patient}` : ''}
                    </div>
                  </td>
                  <td className="n">
                    <bdi dir="ltr">{money(l.base)}</bdi>
                  </td>
                  <td className="n">
                    <bdi>{ruleText(l)}</bdi>
                  </td>
                  <td className="n">
                    <bdi dir="ltr">{money(l.amount)}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            الإجمالي: <bdi dir="ltr">{money(s.total)}</bdi>
          </p>
          <Signatures />
        </>
      }
    />
  );
}

/** The statement of the period on screen, with the balance it starts from. */
export function StatementPaper({ statement: s, from }: { statement: Statement; from: string }) {
  return (
    <A4Document
      title="كشف حساب طبيب"
      number={null}
      warning={null}
      partyLabel="الطبيب"
      customer={doctorOf(s.doctor.name)}
      dates={[['من تاريخ', from || null]]}
      lines={[]}
      totals={NONE}
      notes={[]}
      body={
        <>
          {from ? (
            <p>
              رصيد سابق: <bdi dir="ltr">{money(s.brought)}</bdi>
            </p>
          ) : null}
          <table className="a4-lines">
            <thead>
              <tr>
                <th>التاريخ</th>
                <th className="a4-item">البيان</th>
                <th className="n">المبلغ</th>
                <th className="n">الرصيد</th>
              </tr>
            </thead>
            <tbody>
              {s.items
                .filter((i) => !i.reversed)
                .map((i) => (
                  <tr key={i.id}>
                    <td>
                      <bdi>{formatDate(i.date)}</bdi>
                    </td>
                    <td className="a4-item">
                      {ENTRY[i.type]}
                      {i.number ? (
                        <>
                          {' '}
                          <bdi>{i.number}</bdi>
                        </>
                      ) : null}
                      {i.note ? ` · ${i.note}` : ''}
                    </td>
                    <td className="n">
                      <bdi dir="ltr">{money(i.amount)}</bdi>
                    </td>
                    <td className="n">
                      <bdi dir="ltr">{money(i.balance)}</bdi>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
          <Signatures />
        </>
      }
    />
  );
}
