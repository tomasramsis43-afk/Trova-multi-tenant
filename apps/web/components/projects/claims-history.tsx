'use client';

import Link from 'next/link';
import { useState } from 'react';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin, useMoney } from '../sales/common';
import type { TaxCode } from '../sales/data';
import { Field, SelectField } from '../ui';
import type { Billing, Send, Target } from './billing-data';
import { claimState } from './claim-state';
import { tr } from '../../lib/i18n';

/** The claims made so far, and the release of what the customer holds back. */
export function ClaimsHistory({
  billing,
  target,
  taxes,
  zeroTaxId,
  busy,
  send,
}: {
  billing: Billing;
  target: Target;
  taxes: TaxCode[];
  /** The company's own zero-rate code, when it has one. */
  zeroTaxId: string;
  busy: boolean;
  send: Send;
}) {
  const { access } = useSession();
  const { money } = useMoney();
  const [amount, setAmount] = useState('');
  const [picked, setPicked] = useState('');
  const releaseTax = picked || zeroTaxId;
  const invoicing = can(access, 'projects.projects.manage') && can(access, 'sales.invoices.create');
  const held = Number(billing.retentionHeld) > 0;
  if (!billing.claims.length && !held) return null;

  return (
    <section className="t-panel" aria-labelledby="h-claims">
      <div className="t-panel-h">
        <h2 id="h-claims">{tr('المستخلصات السابقة')}</h2>
      </div>
      <ul className="t-cards">
        {billing.claims.map((c) => {
          const state = c.status ? claimState(c.status, null, money) : null;
          return (
            <li key={c.id}>
              <span className="t-row">
                <Link href={`/sales/invoices/${c.invoiceId}`}>
                  {tr('مستخلص {n}', { n: c.number })} {c.invoiceNumber ?? tr('مسودة')}
                </Link>
                {state ? <span className={`t-badge ${state.tone}`}>{state.text}</span> : null}
              </span>
              <span>
                <span className="t-num">{money(c.total)}</span> · {tr('محتجز')}{' '}
                <span className="t-num">{money(c.retention)}</span> · {tr('دفعة مقدمة')}{' '}
                <span className="t-num">{money(c.advance)}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="t-panel-b t-stack">
        <p>
          {tr('المحتجز القائم')}: <span className="t-num">{money(billing.retentionHeld)}</span>
        </p>
        {invoicing && held ? (
          <div className="t-line-fields">
            <Field
              label={tr('مبلغ الإفراج')}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(latin(e.target.value))}
            />
            <SelectField
              label={tr('رمز ضريبة بنسبة صفر')}
              value={releaseTax}
              onChange={(e) => setPicked(e.target.value)}
            >
              <option value="">{tr('اختر')}</option>
              {taxes
                .filter((t) => Number(t.rate) === 0)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code}
                  </option>
                ))}
            </SelectField>
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy || !amount || !releaseTax || !target.warehouseId || !target.itemId}
              onClick={() =>
                void send(
                  'retention/release',
                  'POST',
                  { ...target, taxCodeId: releaseTax, amount },
                  tr('أُنشئت مسودة فاتورة. راجعها ورحّلها من المبيعات.'),
                ).then((ok) => ok && setAmount(''))
              }
            >
              {tr('فاتورة الإفراج عن المحتجز')}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
