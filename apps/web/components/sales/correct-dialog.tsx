'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { Alert, Dialog, Field } from '../ui';
import { useAction } from './common';
import type { Invoice } from './data';

/** «تصحيح الفاتورة»: cancels the posted invoice with a credit note and opens a copy to edit. */
export function CorrectDialog({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const router = useRouter();
  const { busy, error, run } = useAction();
  const [date, setDate] = useState(today() < invoice.date ? invoice.date : today());
  const [reason, setReason] = useState('');

  async function correct() {
    await run(async () => {
      const r = await api<{ draftId: string }>(`/v1/sales/invoices/${invoice.id}/correct`, {
        method: 'POST',
        body: { date, reason: reason.trim() },
      });
      router.push(`/sales/invoices/new?edit=${r.draftId}`);
    });
  }

  return (
    <Dialog
      title={tr('تصحيح الفاتورة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('تراجع')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !date || !reason.trim()}
            onClick={() => void correct()}
          >
            {tr('إلغاء وفتح نسخة للتعديل')}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>
        {tr(
          'تُلغى الفاتورة {number} بإشعار دائن بكامل قيمتها، وتُفتح نسخة منها لتعديلها وترحيلها. وتنتقل المبالغ المدفوعة عليها إلى الفاتورة الجديدة عند ترحيلها.',
          { number: invoice.number ?? '' },
        )}
      </p>
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('تاريخ التصحيح')}
        type="date"
        value={date}
        min={invoice.date}
        onChange={(e) => setDate(e.target.value)}
      />
      <Field
        label={tr('السبب')}
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
