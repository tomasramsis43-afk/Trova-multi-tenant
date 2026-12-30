import { sub } from '@trova/money';
import { tr } from '../../lib/i18n';
import { formatDate, formatDateTime } from '../../lib/format';
import { useSeller } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import type { Order } from './data';

/** The visit report the customer keeps: what was done, the parts, and their signature. */
export function VisitPaper({ order: o }: { order: Order }) {
  const seller = useSeller();
  const parts = o.parts
    .flatMap((p) => p.lines)
    .filter((l) => Number(l.qty) > Number(l.returnedQty));
  return (
    <PrintPortal page="size: A4; margin: 14mm">
      <div style={{ fontSize: 13, color: '#111' }}>
        <h1 style={{ fontSize: 20, textAlign: 'center' }}>{tr('تقرير زيارة صيانة')}</h1>
        <p>
          <b>{seller.tradeName ?? seller.legalName}</b>
          {seller.vatNumber ? ` · ${tr('الرقم الضريبي')} ${seller.vatNumber}` : ''}
        </p>
        <p>
          <span dir="ltr">{o.number}</span> · {o.title}
        </p>
        {o.customer ? (
          <p>
            {tr('العميل')}: {o.customer.nameAr}
          </p>
        ) : null}
        <p>
          {tr('المعدة')}: {o.equipment.name} <span dir="ltr">({o.equipment.code})</span>
        </p>
        {o.visitAt ? (
          <p>
            {tr('الموعد')}: {formatDateTime(o.visitAt)}
          </p>
        ) : null}
        {o.finishedOn ? (
          <p>
            {tr('انتهى في')}: {formatDate(o.finishedOn)}
          </p>
        ) : null}
        {o.description ? <p style={{ whiteSpace: 'pre-wrap' }}>{o.description}</p> : null}
        <h2 style={{ fontSize: 15 }}>{tr('العمل الذي تم')}</h2>
        <p style={{ whiteSpace: 'pre-wrap' }}>{o.workDone ?? '—'}</p>
        {parts.length ? (
          <>
            <h2 style={{ fontSize: 15 }}>{tr('قطع الغيار')}</h2>
            <ul>
              {parts.map((l, i) => (
                <li key={i}>
                  {l.nameAr} × {sub(l.qty, l.returnedQty)} {l.baseUnit}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <div style={{ marginTop: 30 }}>
          <p>{tr('توقيع العميل')}</p>
          {o.signature ? (
            <>
              <img
                src={`data:image/png;base64,${o.signature.image}`}
                alt=""
                style={{ maxWidth: 300, borderBottom: '1px solid #999' }}
              />
              <p>
                {o.signature.signerName} · {formatDateTime(o.signature.signedAt)}
              </p>
            </>
          ) : (
            <p>________________</p>
          )}
        </div>
      </div>
    </PrintPortal>
  );
}
