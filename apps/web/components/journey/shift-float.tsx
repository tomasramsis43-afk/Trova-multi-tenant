'use client';

// An open shift's float the books do not hold: booked as capital, only when a person says so.
import { useState } from 'react';
import { api } from '../../lib/api';
import { money } from '../../lib/cash-timeline';
import { messageFor } from '../../lib/errors';
import { tr } from '../../lib/i18n';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Alert, Dialog } from '../ui';

export function ShiftFloat({
  gap,
  onDone,
}: {
  gap: { shiftId: string; amount: string };
  onDone: () => void;
}) {
  const { access } = useSession();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!access.subscription.writable || !can(access, 'accounting.journal.post')) return null;

  // The figures are read again on closing: a try whose answer was lost may have gone through.
  const close = () => {
    setOpen(false);
    setError(null);
    onDone();
  };
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/pos/shifts/${gap.shiftId}/float`, {
        method: 'POST',
        body: { cash: gap.amount },
      });
      close();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="t-linkbtn" onClick={() => setOpen(true)}>
        {tr('في عهدة الوردية {amount} غير مقيدة في الدفاتر. سجّلها', { amount: money(gap.amount) })}
      </button>
      {open ? (
        <Dialog
          title={tr('عهدة فتح الوردية')}
          onClose={close}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={close}>
                {tr('إلغاء')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy}
                onClick={() => void save()}
              >
                {tr('تسجيل المبلغ')}
              </button>
            </>
          }
        >
          {error ? <Alert tone="bad" title={error} /> : null}
          <p>
            {tr(
              'سجّلها إذا كانت نقدية هذه العهدة أموالًا جديدة على النشاط (ليست من الصندوق). يُسجَّل مبلغ {amount} ضمن رأس المال.',
              {
                amount: money(gap.amount),
              },
            )}
          </p>
        </Dialog>
      ) : null}
    </>
  );
}
