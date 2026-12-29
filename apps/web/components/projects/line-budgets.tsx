'use client';

import { compare } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin, Messages, qtyText, useAction, useLoad, useMoney } from '../sales/common';
import { Dialog, Field, Loading, SelectField } from '../ui';
import type { Billing } from './billing-data';

interface Cost {
  journalLineId: string;
  date: string;
  number: string | null;
  memo: string | null;
  account: string;
  amount: string;
  /** Came with the reversal of an entry: it follows that entry's share. */
  mirrored?: boolean;
}

interface Item {
  id: string;
  description: string;
  qty: string;
  unitCost: string | null;
  budget: string | null;
  actual: string;
  remaining: string | null;
  costs: Cost[];
}

interface Budget {
  lines: Item[];
  unallocated: Cost[];
  totals: { budget: string; actual: string; unallocated: string };
}

const AMOUNT = /^\d{1,14}(\.\d{1,6})?$/;
const bare = (v: string) => v.replace(/^-/, '');

/** Each contract item's budget against what was spent on it. */
export function LineBudgets({
  base,
  projectId,
  contract,
  manage,
}: {
  base: string;
  projectId: string;
  contract: Billing['contract'];
  manage: boolean;
}) {
  const { access } = useSession();
  const { money } = useMoney();
  const data = useLoad(
    () => api<Budget>(`${base}/budget`),
    `${base}|${contract.map((l) => `${l.id}:${l.qty}`).join()}`,
  );
  const { busy, error, run } = useAction();
  const [pricing, setPricing] = useState<Item | null>(null);
  const [placing, setPlacing] = useState<Cost | null>(null);
  const issues =
    access.modules.includes('inventory') && can(access, 'inventory.adjustments.create');

  async function send(path: string, method: 'PUT' | 'POST', body: object) {
    const ok = await run(async () => {
      await api(`${base}/budget/${path}`, { method, body });
    });
    if (ok) {
      setPricing(null);
      setPlacing(null);
      data.reload();
    }
  }
  const costText = (c: Cost) => [formatDate(c.date), c.account, c.number, c.memo].filter(Boolean);

  const b = data.data;
  return (
    <section className="t-panel" aria-labelledby="h-budget">
      <div className="t-panel-b t-stack">
        <h2 id="h-budget">{tr('موازنة البنود')}</h2>
        <Messages error={error ?? data.error} />
        {!b ? (
          data.error ? null : (
            <Loading />
          )
        ) : (
          <>
            <p>
              {tr('الموازنة')} <b className="t-num">{money(b.totals.budget)}</b>
              {' · '}
              {tr('المنصرف على البنود')} <b className="t-num">{money(b.totals.actual)}</b>
              {' · '}
              {tr('تكاليف لم توزع')} <b className="t-num">{money(b.totals.unallocated)}</b>
            </p>
            <ul className="t-rows">
              {b.lines.map((l) => (
                <li key={l.id} style={{ flexWrap: 'wrap' }}>
                  <span className="t-grow">
                    <b>{l.description}</b>
                    <span className="t-muted" style={{ display: 'block' }}>
                      {l.unitCost === null ? (
                        tr('لم تحدد تكلفة تقديرية')
                      ) : (
                        <>
                          {tr('الموازنة')} <span className="t-num">{money(l.budget!)}</span> (
                          <span className="t-num">
                            {qtyText(l.qty)} × {money(l.unitCost)}
                          </span>
                          )
                        </>
                      )}
                      {' · '}
                      {tr('المنصرف')} <span className="t-num">{money(l.actual)}</span>
                    </span>
                  </span>
                  {l.remaining === null ? null : compare(l.remaining, '0') < 0 ? (
                    <span className="t-badge is-bad">
                      {tr('تجاوز {amount}', { amount: money(bare(l.remaining)) })}
                    </span>
                  ) : (
                    <span className="t-badge is-ok">
                      {tr('متبقي {amount}', { amount: money(l.remaining) })}
                    </span>
                  )}
                  {manage ? (
                    <button
                      type="button"
                      className="t-btn t-btn-secondary"
                      onClick={() => setPricing(l)}
                    >
                      {tr('التكلفة التقديرية')}
                    </button>
                  ) : null}
                  {issues ? (
                    <Link
                      className="t-btn t-btn-secondary"
                      href={`/inventory/adjustments/new?project=${projectId}&line=${l.id}&lineName=${encodeURIComponent(l.description)}`}
                    >
                      {tr('صرف مواد')}
                    </Link>
                  ) : null}
                  {l.costs.length ? (
                    <details className="t-disclosure" style={{ flexBasis: '100%' }}>
                      <summary>{tr('تفاصيل المنصرف')}</summary>
                      <ul className="t-rows">
                        {l.costs.map((c, i) => (
                          <li key={`${c.journalLineId}-${i}`}>
                            <span className="t-grow t-muted">{costText(c).join(' · ')}</span>
                            <span className="t-num">{money(c.amount)}</span>
                            {manage && !c.mirrored ? (
                              <button
                                type="button"
                                className="t-btn t-btn-danger-quiet"
                                disabled={busy}
                                onClick={() =>
                                  void send('costs/remove', 'POST', {
                                    journalLineId: c.journalLineId,
                                    contractLineId: l.id,
                                  })
                                }
                              >
                                {tr('إزالة من البند')}
                              </button>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
            {b.unallocated.length ? (
              <details className="t-disclosure">
                <summary>{tr('تكاليف المشروع غير الموزعة على البنود')}</summary>
                <ul className="t-rows">
                  {b.unallocated.map((c) => (
                    <li key={c.journalLineId}>
                      <span className="t-grow t-muted">{costText(c).join(' · ')}</span>
                      <span className="t-num">{money(c.amount)}</span>
                      {manage ? (
                        <button
                          type="button"
                          className="t-btn t-btn-secondary"
                          onClick={() => setPlacing(c)}
                        >
                          {tr('تحميلها على بند')}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        )}
      </div>
      {pricing ? (
        <UnitCostDialog
          item={pricing}
          busy={busy}
          onClose={() => setPricing(null)}
          onSave={(unitCost) => void send(`lines/${pricing.id}`, 'PUT', { unitCost })}
        />
      ) : null}
      {placing && b ? (
        <PlaceDialog
          cost={placing}
          items={b.lines}
          busy={busy}
          onClose={() => setPlacing(null)}
          onSave={(contractLineId, amount) =>
            void send('costs', 'POST', {
              journalLineId: placing.journalLineId,
              contractLineId,
              amount,
            })
          }
        />
      ) : null}
    </section>
  );
}

function footer(busy: boolean, ready: boolean, onClose: () => void, onSave: () => void) {
  return (
    <>
      <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
        {tr('إلغاء')}
      </button>
      <button
        type="button"
        className="t-btn t-btn-primary"
        disabled={busy || !ready}
        onClick={onSave}
      >
        {tr('حفظ')}
      </button>
    </>
  );
}

function UnitCostDialog({
  item,
  busy,
  onClose,
  onSave,
}: {
  item: Item;
  busy: boolean;
  onClose: () => void;
  onSave: (unitCost: string | null) => void;
}) {
  const [value, setValue] = useState(item.unitCost ?? '');
  const typed = latin(value);
  const ready = typed === '' || AMOUNT.test(typed);
  return (
    <Dialog
      title={tr('التكلفة التقديرية')}
      onClose={onClose}
      footer={footer(busy, ready, onClose, () => onSave(typed === '' ? null : typed))}
    >
      <Field
        label={tr('تكلفة الوحدة التقديرية')}
        hint={tr('{name}، الكمية {qty}', { name: item.description, qty: qtyText(item.qty) })}
        inputMode="decimal"
        dir="ltr"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
    </Dialog>
  );
}

function PlaceDialog({
  cost,
  items,
  busy,
  onClose,
  onSave,
}: {
  cost: Cost;
  items: Item[];
  busy: boolean;
  onClose: () => void;
  onSave: (contractLineId: string, amount: string) => void;
}) {
  const whole = bare(cost.amount);
  const [lineId, setLineId] = useState('');
  const [value, setValue] = useState(whole);
  const typed = latin(value);
  const fits = AMOUNT.test(typed) && compare(typed, '0') > 0 && compare(typed, whole) <= 0;
  return (
    <Dialog
      title={tr('تحميلها على بند')}
      onClose={onClose}
      footer={footer(busy, fits && !!lineId, onClose, () => onSave(lineId, typed))}
    >
      <SelectField label={tr('البند')} value={lineId} onChange={(e) => setLineId(e.target.value)}>
        <option value="">{tr('اختر البند')}</option>
        {items.map((i) => (
          <option key={i.id} value={i.id}>
            {i.description}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('المبلغ')}
        hint={tr('يمكن تحميل جزء منه وتوزيع الباقي على بند آخر.')}
        error={fits ? null : tr('أدخل مبلغًا لا يزيد على التكلفة')}
        inputMode="decimal"
        dir="ltr"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
    </Dialog>
  );
}
