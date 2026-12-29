'use client';

import { currencyLabel, formatAmount } from '../../lib/format';
import { trx, tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { useSession } from '../../lib/session';
import { Alert } from '../ui';
import type { Bill, Refusal } from './data';

/** Whether collecting on the insurer waits for an approval. An emergency never does. */
export const blocks = (bill: Bill | undefined): boolean =>
  Boolean(bill && !bill.approval.emergency && (bill.approval.missing || bill.approval.exceeded));

export function Refused({ why }: { why: Refusal | null | undefined }) {
  return why ? <Alert tone="warn" title={tr(CLINIC_ERRORS[why]!)} /> : null;
}

/** An insured bill under the contract: what is covered, what is not, and what waits. */
export function BillBreakdown({ bill }: { bill: Bill | undefined }) {
  const { access } = useSession();
  if (!bill?.contract || !access) return null;
  const money = (v: string) => (
    <bdi>
      {formatAmount(v, 2)} {currencyLabel(access.company.baseCurrency)}
    </bdi>
  );
  const { missing, exceeded, emergency } = bill.approval;
  return (
    <>
      <p>
        {tr('المغطى بسعر العقد')}: <b>{money(bill.covered)}</b> · {tr('على شركة التأمين')}:{' '}
        <b>{money(bill.billed)}</b>
      </p>
      {bill.uncoveredCount ? (
        <p>
          {trx('غير المغطى ({n}) يدفعه المريض بسعر المنشأة: {amount}', {
            n: <bdi>{bill.uncoveredCount}</bdi>,
            amount: <b>{money(bill.uncovered)}</b>,
          })}
        </p>
      ) : null}
      {emergency && (missing || exceeded) ? (
        <Alert
          tone="info"
          title={tr('حالة طوارئ: التحصيل لا ينتظر الموافقة المسبقة. اطلبها من شركة التأمين بعده.')}
        />
      ) : (
        <>
          {missing ? (
            <Alert tone="warn" title={tr('بنود تحتاج إلى موافقة مسبقة: {n}', { n: missing })} />
          ) : null}
          {exceeded ? (
            <Alert
              tone="warn"
              title={tr(
                'المطلوب من شركة التأمين {amount} أكبر من المبلغ الموافق عليه {approved}.',
                {
                  amount: formatAmount(exceeded.amount, 2),
                  approved: formatAmount(exceeded.approved, 2),
                },
              )}
            />
          ) : null}
        </>
      )}
    </>
  );
}
