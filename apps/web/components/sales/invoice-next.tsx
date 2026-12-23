'use client';

import { isZero } from '@trova/money';
import Link from 'next/link';
import { currencyLabel } from '../../lib/format';
import { daysLate, dueWords } from '../../lib/invoices';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { useMoney } from './common';
import type { Invoice } from './data';
import { foreignMoney } from './fx';

/** «الخطوة التالية»: what this invoice waits for. Hiding buttons is for clarity only. */
export function NextStep({
  invoice,
  open,
  fxOpen = null,
  today,
  busy,
  onPost,
  onDelete,
  onRemind,
}: {
  invoice: Invoice;
  /** Null when not posted, or when this user may not know it. */
  open: string | null;
  /** What is open in a foreign invoice's currency. */
  fxOpen?: string | null;
  today: string;
  busy: boolean;
  onPost: () => void;
  onDelete: () => void;
  /** Absent when there is no one to remind. */
  onRemind?: () => void;
}) {
  const { access } = useSession();
  const { money, currency } = useMoney();
  const { id, status } = invoice;
  const mayCreate = can(access, 'sales.invoices.create');
  // A foreign invoice is owed in its own currency, whatever base value is left on it.
  const foreign = fxOpen === null ? null : (invoice.currency ?? null);
  const due = foreign ? fxOpen : open;
  const collecting = status === 'posted' && due !== null && !isZero(due);

  if (status === 'draft') {
    const mayPost = can(access, 'sales.invoices.post');
    return (
      <div className="t-next">
        <h2>{mayPost ? 'الخطوة التالية: راجعها ثم رحّلها' : 'مسودة تنتظر الترحيل'}</h2>
        {mayPost ? (
          <button type="button" className="t-btn is-main" disabled={busy} onClick={onPost}>
            ترحيل
          </button>
        ) : null}
        {mayCreate ? (
          <>
            <Link className="t-btn is-second" href={`/sales/invoices/new?edit=${id}`}>
              تعديل
            </Link>
            <button type="button" className="t-btn is-second" disabled={busy} onClick={onDelete}>
              حذف
            </button>
          </>
        ) : null}
      </div>
    );
  }
  if (status === 'pending_approval') {
    return (
      <div className="t-next" role="status">
        <h2>الفاتورة بانتظار الموافقة</h2>
        <p>
          لا تُعدَّل ولا تُرحَّل حتى يُتخذ القرار من <Link href="/approvals">صندوق الموافقات</Link>.
        </p>
      </div>
    );
  }
  if (status === 'rejected') {
    return (
      <div className="t-next" role="alert">
        <h2>رُفضت الفاتورة</h2>
        <p>لا يمكن تعديلها. أنشئ فاتورة جديدة.</p>
        {mayCreate ? (
          <Link className="t-btn is-main" href="/sales/invoices/new">
            فاتورة جديدة
          </Link>
        ) : null}
      </div>
    );
  }
  if (due !== null && isZero(due)) {
    return (
      <div className="t-next">
        <h2>اكتملت الصفقة</h2>
        <p>مسددة بالكامل، ولا شيء ينتظرك فيها.</p>
      </div>
    );
  }
  if (!collecting) return null;
  const owed = foreign ? foreignMoney(due, foreign) : money(due);
  const late = daysLate(invoice.dueDate, today);
  const words = dueWords(invoice.dueDate, today);
  return (
    <div className="t-next is-collect">
      <h2>الخطوة التالية: التحصيل</h2>
      <p>
        {late > 0 ? words : late === 0 ? 'موعدها اليوم' : `موعدها ${words}`}. المتبقي {owed}{' '}
        {currencyLabel(foreign ?? currency)}.
      </p>
      {can(access, 'sales.receipts.create') ? (
        <Link
          className="t-btn is-main"
          href={`/sales/receipts/new?customer=${invoice.customerId}&invoice=${id}`}
        >
          سجّل قبضًا
        </Link>
      ) : null}
      {onRemind && late >= 0 ? (
        <button type="button" className="t-btn is-second" onClick={onRemind}>
          ذكّرهم بواتساب
        </button>
      ) : null}
    </div>
  );
}
