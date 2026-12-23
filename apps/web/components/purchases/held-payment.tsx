'use client';

import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { Dialog } from '../ui';
import { Pending, money, useLoad } from './common';
import { useSession } from '../../lib/session';
import { tr } from '../../lib/i18n';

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
  /** A null `number`: an invoice of a branch outside the reader's. */
  allocations: { number: string | null; amount: string | null; fxAmount?: string | null }[];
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
        [tr('المورد'), data.supplierName],
        [tr('المبلغ'), money(data.amount, currency)],
        [
          tr('بعملة الفاتورة'),
          data.currency ? `${money(data.fxAmount!, data.currency)} ${data.currency}` : '',
        ],
        [tr('التاريخ'), formatDate(data.date)],
        [tr('من حساب'), data.accountName],
        [tr('الفرع'), data.branchName],
        [tr('المرجع'), data.reference ?? ''],
        [tr('البيان'), data.memo ?? ''],
        [tr('مقدم الطلب'), data.requestedBy],
        [
          tr('الفواتير'),
          data.allocations
            .map((a) => {
              const name = a.number ?? tr('في فرع آخر');
              return data.currency
                ? `${name}: ${money(a.fxAmount!, data.currency)} ${data.currency}`
                : `${name}: ${money(a.amount!, currency)}`;
            })
            .join(tr('، ')) || tr('دفعة مقدمة'),
        ],
      ]
    : [];
  return (
    <Dialog
      title={tr('سند صرف بانتظار الموافقة')}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
          {tr('إغلاق')}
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
