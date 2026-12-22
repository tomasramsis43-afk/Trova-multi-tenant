import { currencyLabel, formatAmount, formatDateTime } from '../../lib/format';
import type { PosConfig, ReceiptData } from '../../lib/pos/config';

/** The simplified invoice as printed. The tax QR arrives with the e-invoicing stage (ZATCA). */
export function Receipt({
  number,
  data,
  config,
}: {
  number: string;
  data: ReceiptData;
  config: PosConfig;
}) {
  const money = (v: string) => formatAmount(v);
  const saudi = config.countryCode === 'SA';
  const back = data.returnOf;
  const title = back
    ? saudi
      ? 'إشعار دائن مبسط'
      : 'إيصال مرتجع'
    : saudi
      ? 'فاتورة ضريبية مبسطة'
      : 'إيصال بيع';
  return (
    <div className="pos-receipt">
      <h3>{title}</h3>
      <p className="pos-muted pos-center">{data.companyName}</p>
      {data.vatNumber ? (
        <p className="pos-muted pos-center">
          الرقم الضريبي <span className="t-num">{data.vatNumber}</span>
        </p>
      ) : null}
      <p className="pos-muted pos-center t-num">
        <span data-testid="receipt-number">{number}</span> {formatDateTime(data.at)}
      </p>
      {back ? (
        <p className="pos-muted pos-center">
          مرتجع من الفاتورة <span className="t-num">{back.number}</span>، السبب: {back.reason}
        </p>
      ) : null}
      <table>
        <thead>
          <tr>
            <th>الصنف</th>
            <th>الكمية</th>
            <th>المبلغ</th>
          </tr>
        </thead>
        <tbody>
          {data.lines.map((l, i) => (
            <tr key={i}>
              <td>{l.name}</td>
              <td className="t-num">{l.qty}</td>
              <td className="t-num">{money(l.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {Number(data.discountPercent) > 0 ? (
        <p className="pos-row">
          <span>خصم {data.discountPercent}% مطبق على الأسطر</span>
        </p>
      ) : null}
      <p className="pos-row">
        <span>الإجمالي قبل الضريبة</span>
        <span className="t-num">{money(data.net)}</span>
      </p>
      <p className="pos-row">
        <span>ضريبة القيمة المضافة</span>
        <span className="t-num">{money(data.tax)}</span>
      </p>
      <p className="pos-row pos-strong">
        <span>
          {back ? 'المبلغ المسترد' : 'الإجمالي'} {currencyLabel(config.currency)}
        </span>
        <span className="t-num">{money(data.total)}</span>
      </p>
      {back ? null : (
        <>
          <p className="pos-row pos-muted">
            <span>المستلم</span>
            <span className="t-num">{money(data.tendered)}</span>
          </p>
          <p className="pos-row pos-muted">
            <span>الباقي</span>
            <span className="t-num" data-testid="change">
              {money(data.change)}
            </span>
          </p>
        </>
      )}
    </div>
  );
}
