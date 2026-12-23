'use client';

import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { Dialog } from '../ui';
import { Pending, money, useLoad } from './common';
import { useSession } from '../../lib/session';

interface Held {
  amount: string;
  currency?: string | null;
  fxAmount?: string | null;
  date: string;
  supplierName: string;
  branchName: string;
  accountName: string;
  reference: string | null;
  memo: string | null;
  requestedBy: string;
  /** A foreign payment states `fxAmount` and no base `amount`. */
  allocations: { number: string; amount: string | null; fxAmount?: string | null }[];
}

/** What a supplier payment waiting for approval would book. */
export function HeldPaymentDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const currency = useSession().access.company.baseCurrency;
  const { data, error, reload } = useLoad(
    () => api<Held>(`/v1/purchases/payments/pending/${id}`),
    id,
  );
  const facts: [string, string][] = data
    ? [
        ['المورد', data.supplierName],
        ['المبلغ', money(data.amount, currency)],
        [
          'بعملة الفاتورة',
          data.currency ? `${money(data.fxAmount!, data.currency)} ${data.currency}` : '',
        ],
        ['التاريخ', formatDate(data.date)],
        ['من حساب', data.accountName],
        ['الفرع', data.branchName],
        ['المرجع', data.reference ?? ''],
        ['البيان', data.memo ?? ''],
        ['مقدم الطلب', data.requestedBy],
        [
          'الفواتير',
          data.allocations
            .map((a) =>
              data.currency
                ? `${a.number}: ${money(a.fxAmount!, data.currency)} ${data.currency}`
                : `${a.number}: ${money(a.amount!, currency)}`,
            )
            .join('، ') || 'دفعة مقدمة',
        ],
      ]
    : [];
  return (
    <Dialog
      title="سند صرف بانتظار الموافقة"
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
          إغلاق
        </button>
      }
    >
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : (
        <dl className="t-facts">
          {facts
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
        </dl>
      )}
    </Dialog>
  );
}
