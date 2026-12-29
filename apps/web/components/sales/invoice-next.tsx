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
import { tr } from '../../lib/i18n';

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
        <h2>{mayPost ? tr('الخطوة التالية: راجعها ثم رحّلها') : tr('مسودة تنتظر الترحيل')}</h2>
        {mayPost ? (
          <button type="button" className="t-btn is-main" disabled={busy} onClick={onPost}>
            {tr('ترحيل', undefined, 'post')}
          </button>
        ) : null}
        {mayCreate ? (
          <>
            <Link className="t-btn is-second" href={`/sales/invoices/new?edit=${id}`}>
              {tr('تعديل')}
            </Link>
            <button type="button" className="t-btn is-second" disabled={busy} onClick={onDelete}>
              {tr('حذف')}
            </button>
          </>
        ) : null}
      </div>
    );
  }
  if (status === 'pending_approval') {
    return (
      <div className="t-next" role="status">
        <h2>{tr('الفاتورة بانتظار الموافقة')}</h2>
        <p>
          {tr('لا تُعدَّل ولا تُرحَّل حتى يُتخذ القرار من')}{' '}
          <Link href="/approvals">{tr('صندوق الموافقات')}</Link>.
        </p>
      </div>
    );
  }
  if (status === 'rejected') {
    return (
      <div className="t-next" role="alert">
        <h2>{tr('رُفضت الفاتورة')}</h2>
        <p>{tr('لا يمكن تعديلها. أنشئ فاتورة جديدة.')}</p>
        {mayCreate ? (
          <Link className="t-btn is-main" href="/sales/invoices/new">
            {tr('فاتورة جديدة')}
          </Link>
        ) : null}
      </div>
    );
  }
  if (invoice.replacedBy) {
    return (
      <div className="t-next">
        <h2>{tr('أُلغيت الفاتورة')}</h2>
        <p>{tr('أُلغيت بإشعار دائن وحلّت محلها فاتورة أخرى، ولا شيء ينتظرك فيها.')}</p>
      </div>
    );
  }
  if (due !== null && isZero(due)) {
    return (
      <div className="t-next">
        <h2>{tr('اكتملت الصفقة')}</h2>
        <p>{tr('مسددة بالكامل، ولا شيء ينتظرك فيها.')}</p>
      </div>
    );
  }
  if (!collecting) return null;
  const owed = foreign ? foreignMoney(due, foreign) : money(due);
  const late = daysLate(invoice.dueDate, today);
  const words = dueWords(invoice.dueDate, today);
  return (
    <div className="t-next is-collect">
      <h2>{tr('الخطوة التالية: التحصيل')}</h2>
      <p>
        {late > 0 ? words : late === 0 ? tr('موعدها اليوم') : tr('موعدها {words}', { words })}
        {tr('. المتبقي')} {owed} {currencyLabel(foreign ?? currency)}.
      </p>
      {can(access, 'sales.receipts.create') ? (
        <Link
          className="t-btn is-main"
          href={`/sales/receipts/new?customer=${invoice.customerId}&invoice=${id}`}
        >
          {tr('سجّل قبضًا')}
        </Link>
      ) : null}
      {onRemind && late >= 0 ? (
        <button type="button" className="t-btn is-second" onClick={onRemind}>
          {tr('ذكّرهم بواتساب')}
        </button>
      ) : null}
    </div>
  );
}
