'use client';

import { useState, type FormEvent } from 'react';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { useMoney } from '../sales/common';
import { Field, SelectField } from '../ui';
import type { Billing, Send, Target } from './billing-data';
import type { ProjectDetail } from './data';
import { tr } from '../../lib/i18n';

/** Billing by milestones and by logged hours. */
export function MilestoneBilling({
  project,
  billing: b,
  target,
  ready,
  members,
  busy,
  send,
}: {
  project: ProjectDetail;
  billing: Billing;
  target: Target;
  ready: boolean;
  members: { userId: string; email: string }[];
  busy: boolean;
  send: Send;
}) {
  const { access } = useSession();
  const { money } = useMoney();
  const [milestoneIds, setMilestones] = useState<string[]>([]);
  const [timeUntil, setTimeUntil] = useState('');
  const [rate, setRate] = useState<string | null>(null);
  const [people, setPeople] = useState<Billing['people'] | null>(null);
  const manage = can(access, 'projects.projects.manage');
  const invoicing = manage && can(access, 'sales.invoices.create');
  const rateValue = rate ?? b.billingRate ?? '';
  const peopleValue = people ?? b.people;
  const openMilestones = project.milestones.filter(
    (m) => m.amount && !b.billedMilestoneIds.includes(m.id),
  );

  async function bill(e: FormEvent) {
    e.preventDefault();
    const body = { ...target, milestoneIds, ...(timeUntil ? { timeUntil } : {}) };
    const done = tr('أُنشئت مسودة فاتورة. راجعها ورحّلها من المبيعات.');
    if (await send('billing/invoice', 'POST', body, done)) setMilestones([]);
  }

  return (
    <section className="t-panel">
      <div className="t-panel-b t-stack">
        <h2>{tr('المراحل والساعات')}</h2>
        <p className="t-muted">{tr('دقائق غير مفوترة: {n}', { n: b.unbilledMinutes })}</p>
        {manage ? (
          <>
            <div className="t-row">
              <Field
                label={tr('سعر فوترة الساعة')}
                inputMode="decimal"
                value={rateValue}
                onChange={(e) => setRate(e.target.value)}
              />
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() =>
                  setPeople([...peopleValue, { userId: members[0]?.userId ?? '', rate: '' }])
                }
              >
                {tr('سعر لشخص')}
              </button>
            </div>
            {peopleValue.map((p, i) => (
              <div className="t-row" key={i}>
                <SelectField
                  label={tr('الشخص')}
                  value={p.userId}
                  onChange={(e) =>
                    setPeople(
                      peopleValue.map((x, n) => (n === i ? { ...x, userId: e.target.value } : x)),
                    )
                  }
                >
                  {members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.email}
                    </option>
                  ))}
                </SelectField>
                <Field
                  label={tr('سعر الساعة')}
                  inputMode="decimal"
                  value={p.rate}
                  onChange={(e) =>
                    setPeople(
                      peopleValue.map((x, n) => (n === i ? { ...x, rate: e.target.value } : x)),
                    )
                  }
                />
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet"
                  onClick={() => setPeople(peopleValue.filter((_, n) => n !== i))}
                >
                  {tr('حذف')}
                </button>
              </div>
            ))}
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() =>
                void send(
                  'billing/rates',
                  'PUT',
                  { billingRate: rateValue || null, people: peopleValue.filter((p) => p.rate) },
                  tr('حُفظت الأسعار.'),
                )
              }
            >
              {tr('حفظ الأسعار')}
            </button>
          </>
        ) : null}
        {invoicing ? (
          <form onSubmit={(e) => void bill(e)}>
            {openMilestones.map((m) => (
              <label className="t-check-row" key={m.id}>
                <input
                  type="checkbox"
                  checked={milestoneIds.includes(m.id)}
                  onChange={(e) =>
                    setMilestones(
                      e.target.checked
                        ? [...milestoneIds, m.id]
                        : milestoneIds.filter((x) => x !== m.id),
                    )
                  }
                />
                {m.name} <span className="t-num">{money(m.amount!)}</span>
              </label>
            ))}
            <Field
              label={tr('فوترة الساعات حتى تاريخ')}
              type="date"
              value={timeUntil}
              onChange={(e) => setTimeUntil(e.target.value)}
            />
            <button
              type="submit"
              className="t-btn t-btn-primary"
              disabled={busy || !ready || (!milestoneIds.length && !timeUntil)}
            >
              {tr('إنشاء مسودة فاتورة')}
            </button>
          </form>
        ) : null}
      </div>
    </section>
  );
}
