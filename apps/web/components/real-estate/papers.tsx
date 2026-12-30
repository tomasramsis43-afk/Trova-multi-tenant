'use client';

import { formatDate } from '../../lib/format';
import { A4Document } from '../print/a4-document';
import { useMoney } from '../sales/common';
import { FREQUENCIES, UNIT_KINDS, type Installment, type Lease } from './data';

const party = (l: Lease) => ({ nameAr: l.tenant, vatNumber: l.tenantVat, address: l.phone });

/** The contract on paper, Arabic like other documents: the clauses are the company's own. */
export function LeasePaper({ lease: l, terms }: { lease: Lease; terms: string | null }) {
  const { money, currency } = useMoney();
  // Charges added later are not part of what was signed.
  const rows = l.installments.filter((r) => !r.cancelled && !r.note);
  const details: [string, string | null][] = [
    ['العقار', [l.property, l.address].filter(Boolean).join('، ')],
    [
      'الوحدة',
      [
        l.unit,
        UNIT_KINDS[l.unitKind],
        l.floor ? `الدور ${l.floor}` : null,
        l.area ? `${Number(l.area)} م²` : null,
      ]
        .filter(Boolean)
        .join('، '),
    ],
    ['مدة العقد', `من ${formatDate(l.startDate)} إلى ${formatDate(l.endDate)}`],
    [
      'الدفعة عند بداية العقد',
      `${money(rows[0]?.amount ?? l.amount)} ${currency} (${FREQUENCIES[l.frequencyMonths as keyof typeof FREQUENCIES]})، شاملة الضريبة`,
    ],
    ['الزيادة السنوية', Number(l.escalationPercent) ? `${Number(l.escalationPercent)}%` : null],
    ['مبلغ الضمان', Number(l.deposit) ? `${money(l.deposit)} ${currency}` : null],
    ['رقم العقد في إيجار', l.externalNo],
  ];
  return (
    <A4Document
      title="عقد إيجار"
      number={l.number}
      warning={l.status === 'ended' ? 'عقد منتهٍ' : l.status === 'cancelled' ? 'عقد ملغى' : null}
      dates={[['تاريخ البداية', l.startDate]]}
      customer={party(l)}
      partyLabel="المستأجر"
      lines={[]}
      totals={{ netTotal: '0', taxTotal: '0', total: '0' }}
      notes={[]}
      body={
        <>
          <p>
            {l.owner ? (
              <>المؤجر: {l.owner}، ويمثله في إدارة العقار الشركة المذكورة أعلاه.</>
            ) : (
              <>المؤجر: الشركة المذكورة أعلاه.</>
            )}
          </p>
          <table className="a4-lines">
            <tbody>
              {details.map(([label, value]) =>
                value ? (
                  <tr key={label}>
                    <td className="a4-item">{label}</td>
                    <td>{value}</td>
                  </tr>
                ) : null,
              )}
            </tbody>
          </table>
          <table className="a4-lines">
            <thead>
              <tr>
                <th>القسط</th>
                <th>تاريخ الاستحقاق</th>
                <th>عن الفترة</th>
                <th className="n">المبلغ ({currency})</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.seq}</td>
                  <td>{formatDate(r.dueDate)}</td>
                  <td>
                    {r.periodFrom && r.periodTo
                      ? `${formatDate(r.periodFrom)} إلى ${formatDate(r.periodTo)}`
                      : ''}
                  </td>
                  <td className="n">{money(r.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {terms ? <div className="a4-memo">{terms}</div> : null}
          {l.notes ? <div className="a4-memo">{l.notes}</div> : null}
          <table className="a4-lines" style={{ marginTop: '14mm' }}>
            <tbody>
              <tr>
                <td>توقيع المؤجر أو من يمثله: ....................</td>
                <td>توقيع المستأجر: ....................</td>
              </tr>
            </tbody>
          </table>
        </>
      }
    />
  );
}

/** Given to a tenant who paid rent that is the property owner's money, not a sale of ours. */
export function RentReceiptPaper({
  lease: l,
  row,
  collection,
}: {
  lease: Lease;
  row: Installment;
  collection: Installment['collections'][number];
}) {
  const { money, currency } = useMoney();
  // A negative amount is rent given back to a tenant who left early.
  const back = collection.amount.startsWith('-');
  const amount = back ? collection.amount.slice(1) : collection.amount;
  return (
    <A4Document
      title={back ? 'إيصال رد إيجار' : 'إيصال استلام إيجار'}
      number={collection.number}
      warning={collection.reversed ? 'إيصال ملغى' : null}
      dates={[['التاريخ', collection.date]]}
      customer={party(l)}
      partyLabel={back ? 'رُد إلى' : 'استلمنا من'}
      lines={[]}
      totals={{ netTotal: amount, taxTotal: '0', total: amount }}
      notes={['هذا المبلغ لحساب مالك العقار وليس فاتورة ضريبية.']}
      body={
        <>
          <p>
            المبلغ:{' '}
            <b>
              {money(amount)} {currency}
            </b>
          </p>
          <p>
            عن {row.note ?? `القسط ${row.seq}`} من عقد الإيجار {l.number}، وحدة {l.unit} بعقار{' '}
            {l.property}
            {row.periodFrom && row.periodTo
              ? `، عن الفترة من ${formatDate(row.periodFrom)} إلى ${formatDate(row.periodTo)}`
              : ''}
            .
          </p>
          {l.owner ? <p>لحساب المالك: {l.owner}</p> : null}
          <p>في حساب: {collection.account}</p>
          <p style={{ marginTop: '14mm' }}>
            {back ? 'توقيع المستأجر' : 'توقيع المستلم'}: ....................
          </p>
        </>
      }
    />
  );
}
