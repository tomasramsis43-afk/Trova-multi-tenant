import { tr } from '../../lib/i18n';
import { formatDate } from '../../lib/format';
import { money } from '../purchases/common';
import { PrintPortal } from '../print/print-portal';
import { useSeller } from '../print/a4-document';
import { BILLING } from './contract-dialog';
import type { Contract } from './data';

/** The contract on A4: the parties, the devices, what is visited and what is paid when. */
export function ContractPaper({ contract: c, currency }: { contract: Contract; currency: string }) {
  const seller = useSeller();
  const billing = BILLING.find(([n]) => n === c.billingMonths)?.[1] ?? '';
  const live = c.installments.filter((i) => !i.cancelled);
  return (
    <PrintPortal page="size: A4; margin: 14mm">
      <div style={{ fontSize: 13, color: '#111' }}>
        <h1 style={{ fontSize: 20, textAlign: 'center' }}>{tr('عقد صيانة')}</h1>
        <p>
          <b>{seller.tradeName ?? seller.legalName}</b>
          {seller.vatNumber ? ` · ${tr('الرقم الضريبي')} ${seller.vatNumber}` : ''}
        </p>
        <p>
          {tr('رقم العقد')}: <span dir="ltr">{c.number}</span> · {c.title}
        </p>
        <p>
          {tr('العميل')}: {c.customer.nameAr}
          {c.customer.phone ? <span dir="ltr"> · {c.customer.phone}</span> : null}
        </p>
        <p>
          {tr('مدة العقد من {from} إلى {to}', {
            from: formatDate(c.startDate),
            to: formatDate(c.endDate),
          })}
          {' · '}
          {tr('زيارة كل {n} شهر', { n: c.visitMonths })}
          {' · '}
          {c.includesParts ? tr('قطع الغيار مشمولة') : tr('قطع الغيار غير مشمولة')}
        </p>
        <h2 style={{ fontSize: 15 }}>{tr('الأجهزة المشمولة')}</h2>
        <ul>
          {c.equipment.map((e) => (
            <li key={e.id}>
              {e.name} <span dir="ltr">({e.code})</span>
            </li>
          ))}
        </ul>
        <h2 style={{ fontSize: 15 }}>
          {tr('الأقساط (شاملة الضريبة)')} · {tr(billing)}
        </h2>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'start' }}>#</th>
              <th style={{ textAlign: 'start' }}>{tr('تاريخ الاستحقاق')}</th>
              <th style={{ textAlign: 'start' }}>{tr('المبلغ')}</th>
            </tr>
          </thead>
          <tbody>
            {live.map((i) => (
              <tr key={i.id} style={{ borderTop: '1px solid #ccc' }}>
                <td>{i.seq}</td>
                <td>{formatDate(i.dueDate)}</td>
                <td>{money(i.amount, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {c.notes ? (
          <>
            <h2 style={{ fontSize: 15 }}>{tr('شروط العقد وملاحظاته')}</h2>
            <p style={{ whiteSpace: 'pre-wrap' }}>{c.notes}</p>
          </>
        ) : null}
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 40 }}>
          <p>{tr('توقيع المنشأة')}: ________________</p>
          <p>{tr('توقيع العميل')}: ________________</p>
        </div>
      </div>
    </PrintPortal>
  );
}
