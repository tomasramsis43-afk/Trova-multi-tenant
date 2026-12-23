'use client';

import { useId, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { isValidAmount } from '../../lib/ledger';
import { Alert, Dialog, Field } from '../ui';

export function LimitDialog({
  current,
  onClose,
  onSaved,
}: {
  current: string | null;
  onClose: () => void;
  onSaved: (limit: string | null) => void;
}) {
  const formId = useId();
  const [amount, setAmount] = useState(current ?? '');
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(value: string | null) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ safeLimit: string | null }>('/v1/accounting/cash-limit', {
        method: 'PUT',
        body: { amount: value },
      });
      onSaved(r.safeLimit);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    // Arabic digits and thousands separators are what people type.
    const value = amount
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[,٬\s]/g, '')
      .replace('٫', '.');
    if (!isValidAmount(value)) return setInvalid(true);
    setInvalid(false);
    void save(value);
  }

  return (
    <Dialog
      title="حدك الآمن"
      onClose={onClose}
      footer={
        <>
          {current !== null ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              disabled={busy}
              onClick={() => void save(null)}
            >
              إزالة الحد
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            إلغاء
          </button>
          <button type="submit" form={formId} className="t-btn t-btn-primary" disabled={busy}>
            حفظ
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <form id={formId} onSubmit={submit} noValidate>
        <Field
          label="المبلغ"
          inputMode="decimal"
          dir="ltr"
          autoFocus
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          hint="أقل رصيد تحب أن يبقى معك في الصندوق والبنك. ننبهك قبل أن تنزل تحته."
          error={invalid ? 'اكتب مبلغًا صحيحًا، مثل 40000.' : null}
        />
      </form>
    </Dialog>
  );
}
