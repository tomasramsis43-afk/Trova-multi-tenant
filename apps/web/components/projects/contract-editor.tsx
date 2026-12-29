'use client';

import { add, compare } from '@trova/money';
import { useState } from 'react';
import { isValueLine, lineValue, trim, valueLine, type ContractLine } from '../../lib/claims';
import { latin, useMoney } from '../sales/common';
import { Field } from '../ui';
import { tr } from '../../lib/i18n';

interface Row {
  id?: string;
  description: string;
  byQty: boolean;
  value: string;
  qty: string;
  unitPrice: string;
  claimed: boolean;
}

const QTY = /^\d{1,12}(\.\d{1,4})?$/;
const PRICE = /^\d{1,14}(\.\d{1,6})?$/;
/** A value is stored as 100 units of a hundredth of it, so it keeps four decimals at most. */
const VALUE = /^\d{1,12}(\.\d{1,4})?$/;
const above0 = (pattern: RegExp, v: string) => pattern.test(v) && compare(v, '0') > 0;

const toRow = (l: ContractLine): Row => ({
  id: l.id,
  description: l.description,
  byQty: !isValueLine(l.qty),
  value: lineValue(l.qty, l.unitPrice),
  qty: trim(l.qty),
  unitPrice: trim(l.unitPrice),
  claimed: compare(l.claimedQty, '0') > 0,
});
const EMPTY: Row = {
  description: '',
  byQty: false,
  value: '',
  qty: '',
  unitPrice: '',
  claimed: false,
};

const valid = (r: Row) =>
  Boolean(r.description.trim()) &&
  (r.byQty ? above0(QTY, r.qty) && PRICE.test(r.unitPrice) : above0(VALUE, r.value));

const worth = (r: Row) =>
  r.byQty
    ? QTY.test(r.qty) && PRICE.test(r.unitPrice)
      ? lineValue(r.qty, r.unitPrice)
      : '0'
    : VALUE.test(r.value)
      ? r.value
      : '0';

/** The lines of the contract and its retention, one under the other. */
export function ContractEditor({
  contract,
  retentionPercent,
  manage,
  busy,
  locked,
  onSave,
}: {
  contract: ContractLine[];
  retentionPercent: string | null;
  manage: boolean;
  busy: boolean;
  /** A change order was approved: only the retention is edited here. */
  locked?: boolean;
  onSave: (body: {
    retentionPercent: string | null;
    lines: { id?: string; description: string; qty: string; unitPrice: string }[];
  }) => Promise<boolean>;
}) {
  const { money } = useMoney();
  const [edited, setEdited] = useState<Row[] | null>(null);
  const [retention, setRetention] = useState<string | null>(null);
  const saved = contract.map(toRow);
  const rows = edited ?? (saved.length ? saved : manage ? [EMPTY] : []);
  const retentionValue = retention ?? retentionPercent ?? '';
  const retentionOk =
    !retentionValue || (/^\d{1,3}(\.\d{1,2})?$/.test(retentionValue) && +retentionValue <= 100);
  const filled = rows.filter((r) => r.id || r.description || r.value || r.qty || r.unitPrice);
  const ok = filled.every(valid) && retentionOk;
  const changed = edited !== null || retention !== null;

  const set = (i: number, patch: Partial<Row>) =>
    setEdited(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  function toggle(i: number, byQty: boolean) {
    const r = rows[i]!;
    // A claimed line keeps its price: its own quantity is what may grow.
    if (r.claimed) return set(i, { byQty });
    // The amount stays what it was, whichever way it is written.
    if (byQty) set(i, { byQty, qty: r.value ? '1' : '', unitPrice: r.value });
    else set(i, { byQty, value: worth(r) === '0' ? '' : worth(r) });
  }

  async function save() {
    const done = await onSave({
      retentionPercent: retentionValue || null,
      lines: filled.map((r) => ({
        ...(r.id ? { id: r.id } : {}),
        description: r.description.trim(),
        ...(r.byQty ? { qty: r.qty, unitPrice: r.unitPrice } : valueLine(r.value)),
      })),
    });
    if (done) {
      setEdited(null);
      setRetention(null);
    }
  }

  return (
    <section className="t-panel" aria-labelledby="h-contract">
      <div className="t-panel-b t-stack">
        <h2 id="h-contract">{tr('بنود العقد')}</h2>
        {locked && manage ? (
          <p className="t-muted">{tr('بعد اعتماد أمر تغيير، تتغير البنود بأمر تغيير آخر فقط.')}</p>
        ) : null}
        {!manage ? (
          <ul className="t-rows">
            {contract.map((l) => (
              <li key={l.id}>
                <span className="t-grow">{l.description}</span>
                <span className="t-num">{money(lineValue(l.qty, l.unitPrice))}</span>
              </li>
            ))}
          </ul>
        ) : (
          <>
            {rows.map((r, i) => (
              <div className="t-line" key={r.id ?? `new-${i}`}>
                <div className="t-line-fields">
                  <div className="t-field is-wide">
                    <label className="t-label" htmlFor={`line-${i}`}>
                      {tr('وصف البند {n}', { n: i + 1 })}
                    </label>
                    <input
                      id={`line-${i}`}
                      className="t-input"
                      maxLength={500}
                      value={r.description}
                      disabled={locked}
                      onChange={(e) => set(i, { description: e.target.value })}
                    />
                  </div>
                  {r.byQty ? (
                    <>
                      <Field
                        label={tr('الكمية')}
                        inputMode="decimal"
                        dir="ltr"
                        value={r.qty}
                        disabled={locked}
                        onChange={(e) => set(i, { qty: latin(e.target.value) })}
                      />
                      <Field
                        label={tr('سعر الوحدة')}
                        inputMode="decimal"
                        dir="ltr"
                        value={r.unitPrice}
                        disabled={locked}
                        onChange={(e) => set(i, { unitPrice: latin(e.target.value) })}
                      />
                    </>
                  ) : (
                    <Field
                      label={tr('القيمة')}
                      inputMode="decimal"
                      dir="ltr"
                      value={r.value}
                      // A claimed line may grow in quantity only, never in price.
                      disabled={r.claimed || locked}
                      error={r.value && !above0(VALUE, r.value) ? tr('مبلغ غير صحيح') : null}
                      onChange={(e) => set(i, { value: latin(e.target.value) })}
                    />
                  )}
                </div>
                <div className="t-row">
                  <label className="t-check-row">
                    <input
                      type="checkbox"
                      checked={r.byQty}
                      disabled={locked || (r.claimed && r.byQty)}
                      onChange={(e) => toggle(i, e.target.checked)}
                    />
                    {tr('بالكمية والسعر')}
                  </label>
                  {r.byQty ? <span className="t-num t-muted">{money(worth(r))}</span> : null}
                  {!locked && !r.claimed && rows.length > 1 ? (
                    <button
                      type="button"
                      className="t-btn t-btn-danger-quiet t-push"
                      onClick={() => setEdited(rows.filter((_, n) => n !== i))}
                    >
                      {tr('حذف البند')}
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
            {locked ? null : (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setEdited([...rows, EMPTY])}
              >
                {tr('إضافة بند')}
              </button>
            )}
            <Field
              label={tr('نسبة المحتجز %')}
              inputMode="decimal"
              dir="ltr"
              value={retentionValue}
              error={retentionOk ? null : tr('نسبة غير صحيحة')}
              onChange={(e) => setRetention(latin(e.target.value))}
            />
          </>
        )}
        <p>
          {tr('مجموع البنود')}{' '}
          <b className="t-num">{money(add('0', ...rows.map((r) => worth(r))))}</b>
        </p>
        {manage ? (
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !ok || !changed}
            onClick={() => void save()}
          >
            {tr('حفظ العقد')}
          </button>
        ) : null}
      </div>
    </section>
  );
}
