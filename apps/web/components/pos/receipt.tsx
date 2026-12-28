import { add, isZero } from '@trova/money';
import QRCode from 'qrcode';
import { currencyLabelAr, formatAmount, formatDateTime } from '../../lib/format';
import type { PosConfig, ReceiptData } from '../../lib/pos/config';
import { taxQrText } from '../../lib/pos/tax-qr';

/** Drawn at once, so that automatic printing never leaves before the code is there. */
function TaxQr({ text }: { text: string }) {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
  let path = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) if (data[y * size + x]) path += `M${x} ${y}h1v1h-1z`;
  }
  return (
    <svg
      className="pos-qr"
      viewBox={`-2 -2 ${size + 4} ${size + 4}`}
      role="img"
      aria-label="رمز الفاتورة الضريبية"
      shapeRendering="crispEdges"
    >
      <rect x={-2} y={-2} width={size + 4} height={size + 4} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** The simplified invoice as printed. */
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
  // Receipts saved before lines kept their tax can only show the amounts before it.
  const withTax = data.lines.every((l) => l.tax !== undefined);
  const title = back
    ? saudi
      ? 'إشعار دائن مبسط'
      : 'إيصال مرتجع'
    : saudi
      ? 'فاتورة ضريبية مبسطة'
      : 'إيصال بيع';
  return (
    <div className="pos-receipt" lang="ar" dir="rtl">
      {config.logo ? <img className="pos-logo" src={config.logo} alt="" /> : null}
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
      {data.order ? <p className="pos-center pos-strong">{data.order}</p> : null}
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
            <th>{withTax && !isZero(data.tax) ? 'شامل الضريبة' : 'المبلغ'}</th>
          </tr>
        </thead>
        <tbody>
          {data.lines.map((l, i) => (
            <tr key={i}>
              <td>
                {l.name}
                {l.lot ? <bdi className="pos-lot t-num">{l.lot}</bdi> : null}
              </td>
              <td className="t-num">{l.qty}</td>
              <td className="t-num">{money(withTax ? add(l.net, l.tax!) : l.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.loyalty ? (
        <div className="receipt-row">
          <span>
            {data.loyalty.used ? `نقاط مستخدمة: ${data.loyalty.used} · ` : ''}
            {`نقاط هذه الفاتورة: ${data.loyalty.earned}`}
          </span>
        </div>
      ) : null}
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
          {back ? 'المبلغ المسترد' : 'الإجمالي'} {currencyLabelAr(config.currency)}
        </span>
        <span className="t-num">{money(data.total)}</span>
      </p>
      {(data.payments ?? []).map((p) => (
        <p className="pos-row pos-muted" key={p.name}>
          <span>{back ? `رُد عبر ${p.name}` : p.name}</span>
          <span className="t-num">{money(p.amount)}</span>
        </p>
      ))}
      {back || (data.payments && isZero(data.tendered)) ? null : (
        <>
          <p className="pos-row pos-muted">
            <span>{data.payments ? 'المستلم نقدًا' : 'المستلم'}</span>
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
      {data.taxQr && data.vatNumber ? (
        <TaxQr
          text={taxQrText({
            seller: data.legalName ?? data.companyName,
            vatNumber: data.vatNumber,
            at: data.at,
            total: data.total,
            tax: data.tax,
          })}
        />
      ) : null}
    </div>
  );
}
