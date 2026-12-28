'use client';

import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { Field } from '../ui';

/** Sends the bill to the patient's insurer, which is what the desk does unless told otherwise. */
export function InsuranceChoice({
  insurance,
  used,
  onUsed,
  approval,
  onApproval,
}: {
  insurance: { insurer: string } | null;
  used: boolean;
  onUsed: (used: boolean) => void;
  approval: string;
  onApproval: (approval: string) => void;
}) {
  if (!insurance) return null;
  return (
    <>
      <label className="t-check">
        <input type="checkbox" checked={used} onChange={(e) => onUsed(e.target.checked)} />
        {tr('على التأمين')}: {insurance.insurer}
      </label>
      {used ? (
        <Field
          label={tr('رقم الموافقة (اختياري)')}
          dir="ltr"
          maxLength={50}
          value={approval}
          onChange={(e) => onApproval(latin(e.target.value))}
        />
      ) : null}
    </>
  );
}
