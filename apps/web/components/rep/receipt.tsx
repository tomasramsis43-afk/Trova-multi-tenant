import { PrintPortal } from '../print/print-portal';
import { tr } from '../../lib/i18n';
import { formatDateTime } from '../../lib/format';
import type { Op, Shop, Snapshot, VanItem } from '../../lib/rep/queue';

export interface Receipt {
  title: string;
  reference: string;
  at: string;
  company: string;
  vatNumber: string | null;
  rep: string;
  customer: string;
  lines: { name: string; qty: string; price: string | null }[];
  total: string | null;
  paid: string | null;
  currency: string;
}

/**
 * The slip the rep hands over for a sale, a collection or a return, built on the phone so that it
 * prints without a network. It is not the tax invoice, which the server issues.
 */
export function receiptOf(op: Op, shot: Snapshot, shop: Shop, items: VanItem[]): Receipt | null {
  if (op.kind === 'visit') return null;
  const base = {
    reference: op.id.slice(-8).toUpperCase(),
    at: op.at,
    company: shot.company?.name ?? '',
    vatNumber: shot.company?.vatNumber ?? null,
    rep: shot.rep.name,
    customer: shop.nameAr,
    currency: shot.currency,
  };
  if (op.kind === 'collect') {
    return { ...base, title: 'إيصال تحصيل', lines: [], total: op.amount, paid: null };
  }
  if (op.kind === 'return') {
    const invoice = shop.invoices.find((i) => i.id === op.invoiceId);
    return {
      ...base,
      title: 'إيصال استلام مرتجع',
      lines: op.lines.map((l) => ({
        name: invoice?.lines.find((x) => x.lineNo === l.invoiceLineNo)?.name ?? '',
        qty: l.qty,
        price: null,
      })),
      total: null,
      paid: null,
    };
  }
  return {
    ...base,
    title: 'إيصال بيع',
    lines: op.lines.map((l) => ({
      name: items.find((i) => i.itemId === l.itemId)?.name ?? '',
      qty: l.qty,
      price: l.unitPrice,
    })),
    total: op.total,
    paid: op.paid,
  };
}

export function ReceiptPaper({ receipt: r }: { receipt: Receipt }) {
  return (
    <PrintPortal page="margin: 3mm;">
      <div style={{ fontSize: 12, maxWidth: '76mm', margin: '0 auto', textAlign: 'center' }}>
        <h3>{r.company}</h3>
        {r.vatNumber ? (
          <p>
            {tr('الرقم الضريبي')} {r.vatNumber}
          </p>
        ) : null}
        <h4>{tr(r.title)}</h4>
        <p>
          {r.reference} · {formatDateTime(r.at)}
        </p>
        <p>
          {r.customer} · {tr('المندوب')}: {r.rep}
        </p>
        {r.lines.length ? (
          <table style={{ width: '100%', textAlign: 'start' }}>
            <tbody>
              {r.lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.name}</td>
                  <td dir="ltr">{l.qty}</td>
                  <td dir="ltr">{l.price ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {r.total !== null ? (
          <p>
            <strong>
              {tr('الإجمالي')}: {r.total} {r.currency}
            </strong>
          </p>
        ) : null}
        {r.paid !== null ? (
          <p>
            {tr('المدفوع')}: {r.paid} {r.currency}
          </p>
        ) : null}
        <p>{tr('هذا الإيصال ليس فاتورة ضريبية.')}</p>
        <p>{tr('التوقيع')}: ....................</p>
      </div>
    </PrintPortal>
  );
}
