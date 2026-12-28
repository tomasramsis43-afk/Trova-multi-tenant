'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { PHARMACY_ERRORS } from '../../lib/messages/pharmacy';
import { latin } from '../inventory/common';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { PHARM, type Insurer } from './data';

export function InsurerDialog({
  insurer,
  onClose,
  onSaved,
}: {
  insurer?: Insurer;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(insurer?.name ?? '');
  const [percent, setPercent] = useState(String(insurer?.copayPercent ?? 20));
  const [max, setMax] = useState(insurer?.copayMax ?? '');
  const [active, setActive] = useState(insurer?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const share = latin(percent);
  const cap = latin(max);
  const valid =
    name.trim() !== '' &&
    /^\d{1,3}$/.test(share) &&
    Number(share) <= 100 &&
    /^(\d{1,12}(\.\d{1,6})?)?$/.test(cap);

  async function save() {
    setBusy(true);
    setError(null);
    const body = { name: name.trim(), copayPercent: Number(share), copayMax: cap || null };
    try {
      if (insurer) {
        await api(`${PHARM}/insurers/${insurer.id}`, {
          method: 'PATCH',
          body: { ...body, isActive: active },
        });
      } else {
        await api(`${PHARM}/insurers`, { method: 'POST', body });
      }
      onSaved();
    } catch (err) {
      setError(errorText(err, PHARMACY_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={insurer ? tr('تعديل شركة التأمين') : tr('شركة تأمين جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void save()} disabled={busy || !valid} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field label={tr('اسم الشركة')} value={name} onChange={(e) => setName(e.target.value)} />
      <Field
        label={tr('نسبة تحمل المريض')}
        inputMode="numeric"
        value={percent}
        onChange={(e) => setPercent(e.target.value)}
      />
      <Field
        label={tr('أقصى مبلغ يتحمله المريض (اختياري)')}
        inputMode="decimal"
        value={max}
        onChange={(e) => setMax(e.target.value)}
      />
      {insurer ? (
        <label className="t-check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {tr('سارية')}
        </label>
      ) : null}
    </Dialog>
  );
}
