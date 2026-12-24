'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Messages, useAction, useLoad, useMoney } from '../sales/common';
import { ITEMS, type Item, type TaxCode, type Warehouse } from '../sales/data';
import { Field, Loading, SelectField } from '../ui';
import { PROJECTS, type ProjectDetail } from './data';

interface Billing {
  billingRate: string | null;
  retentionPercent: string | null;
  people: { userId: string; rate: string }[];
  billedMilestoneIds: string[];
  unbilledMinutes: number;
  contract: {
    id: string;
    description: string;
    qty: string;
    unitPrice: string;
    claimedQty: string;
  }[];
  claims: {
    id: string;
    number: number;
    date: string;
    invoiceId: string;
    invoiceNumber: string | null;
    total: string;
    retention: string;
    advance: string;
  }[];
  retentionHeld: string;
  advanceAvailable: string;
}

interface Line {
  id?: string;
  description: string;
  qty: string;
  unitPrice: string;
}

export function ProjectBilling({
  project,
  onChange,
}: {
  project: ProjectDetail;
  onChange: () => void;
}) {
  const { access } = useSession();
  const { money } = useMoney();
  const base = `${PROJECTS}/${project.id}`;
  const data = useLoad(() => api<Billing>(`${base}/billing`), project.id);
  const lists = useLoad(
    () =>
      Promise.all([
        api<Warehouse[]>('/v1/inventory/warehouses'),
        api<TaxCode[]>('/v1/sales/tax-codes'),
        api<Item[]>(ITEMS),
        api<{ userId: string; email: string }[]>(`${PROJECTS}/people`),
      ]),
    project.id,
  );
  const { busy, error, notice, run } = useAction();
  const [target, setTarget] = useState({
    date: today(),
    warehouseId: '',
    itemId: '',
    taxCodeId: '',
  });
  const [milestoneIds, setMilestones] = useState<string[]>([]);
  const [timeUntil, setTimeUntil] = useState('');
  const [cumulative, setCumulative] = useState<Record<string, string>>({});
  const [advance, setAdvance] = useState('');
  const [releaseAmount, setReleaseAmount] = useState('');
  const [releaseTax, setReleaseTax] = useState('');
  const [rate, setRate] = useState<string | null>(null);
  const [people, setPeople] = useState<Billing['people'] | null>(null);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [retention, setRetention] = useState<string | null>(null);

  if (!data.data || !lists.data) {
    const failed = data.error ?? lists.error;
    return failed ? <Messages error={failed} /> : <Loading />;
  }
  const b = data.data;
  const [warehouses, taxes, items, members] = lists.data;
  const services = items.filter((i) => i.isStocked === false && i.isActive);
  const manage = can(access, 'projects.projects.manage');
  const invoicing = manage && can(access, 'sales.invoices.create');
  const ready = Boolean(target.warehouseId && target.itemId && target.taxCodeId);
  const rateValue = rate ?? b.billingRate ?? '';
  const peopleValue = people ?? b.people;
  const linesValue: Line[] = lines ?? b.contract;
  const retentionValue = retention ?? b.retentionPercent ?? '';

  async function send(path: string, method: 'POST' | 'PUT', body: unknown, done: string) {
    const ok = await run(async () => {
      await api(`${base}/${path}`, { method, body });
      return done;
    });
    if (ok) {
      data.reload();
      onChange();
    }
    return ok;
  }
  const drafted = tr('أُنشئت مسودة فاتورة. راجعها ورحّلها من المبيعات.');

  async function bill(e: FormEvent) {
    e.preventDefault();
    const body = { ...target, milestoneIds, ...(timeUntil ? { timeUntil } : {}) };
    if (await send('billing/invoice', 'POST', body, drafted)) setMilestones([]);
  }

  async function claim(e: FormEvent) {
    e.preventDefault();
    const body = {
      ...target,
      ...(advance ? { advance } : {}),
      lines: Object.entries(cumulative)
        .filter(([, q]) => q !== '')
        .map(([contractLineId, cumulativeQty]) => ({ contractLineId, cumulativeQty })),
    };
    if (await send('claims', 'POST', body, drafted)) {
      setCumulative({});
      setAdvance('');
    }
  }

  const edit = (i: number, patch: Partial<Line>) =>
    setLines(linesValue.map((l, n) => (n === i ? { ...l, ...patch } : l)));

  async function saveContract() {
    const body = {
      retentionPercent: retentionValue || null,
      lines: linesValue.map(({ id, description, qty, unitPrice }) => ({
        ...(id ? { id } : {}),
        description,
        qty,
        unitPrice,
      })),
    };
    if (await send('contract', 'PUT', body, tr('حُفظ العقد.'))) {
      setLines(null);
      setRetention(null);
    }
  }

  const openMilestones = project.milestones.filter(
    (m) => m.amount && !b.billedMilestoneIds.includes(m.id),
  );

  return (
    <>
      <Messages error={error} notice={notice} />
      {invoicing ? (
        <section className="t-panel">
          <h2>{tr('بيانات الفاتورة')}</h2>
          <div className="t-row">
            <Field
              label={tr('التاريخ')}
              type="date"
              value={target.date}
              onChange={(e) => setTarget({ ...target, date: e.target.value })}
            />
            <SelectField
              label={tr('المستودع')}
              value={target.warehouseId}
              onChange={(e) => setTarget({ ...target, warehouseId: e.target.value })}
            >
              <option value="">{tr('اختر')}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.nameAr}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={tr('صنف الخدمة')}
              value={target.itemId}
              onChange={(e) => setTarget({ ...target, itemId: e.target.value })}
            >
              <option value="">{tr('اختر')}</option>
              {services.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.nameAr}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={tr('رمز الضريبة')}
              value={target.taxCodeId}
              onChange={(e) => setTarget({ ...target, taxCodeId: e.target.value })}
            >
              <option value="">{tr('اختر')}</option>
              {taxes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code}
                </option>
              ))}
            </SelectField>
          </div>
        </section>
      ) : null}

      <section className="t-panel">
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
              <label className="t-row" key={m.id}>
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
      </section>

      <section className="t-panel">
        <h2>{tr('العقد والمستخلصات')}</h2>
        <p className="t-muted">
          {tr(
            'الضريبة تُحسب على كامل قيمة المستخلص، والمحتجز والدفعة المقدمة يغيّران المتبقي فقط. راجع المعالجة الضريبية مع المحاسب.',
          )}
        </p>
        <form onSubmit={(e) => void claim(e)}>
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('البند')}</th>
                <th>{tr('الكمية')}</th>
                <th>{tr('السعر')}</th>
                <th>{tr('المستخلص سابقًا')}</th>
                <th>{tr('التراكمي الآن')}</th>
              </tr>
            </thead>
            <tbody>
              {linesValue.map((l, i) => {
                const saved = b.contract.find((c) => c.id === l.id);
                return (
                  <tr key={l.id ?? i}>
                    {(['description', 'qty', 'unitPrice'] as const).map((f) => (
                      <td key={f}>
                        <input
                          className="t-input"
                          aria-label={tr('بند العقد')}
                          disabled={!manage}
                          value={l[f]}
                          onChange={(e) => edit(i, { [f]: e.target.value })}
                        />
                      </td>
                    ))}
                    <td className="t-num">{saved?.claimedQty ?? '0'}</td>
                    <td>
                      {saved && invoicing ? (
                        <input
                          className="t-input"
                          inputMode="decimal"
                          aria-label={tr('التراكمي الآن')}
                          value={cumulative[saved.id] ?? ''}
                          onChange={(e) =>
                            setCumulative({ ...cumulative, [saved.id]: e.target.value })
                          }
                        />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {manage ? (
            <div className="t-row">
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() =>
                  setLines([...linesValue, { description: '', qty: '', unitPrice: '' }])
                }
              >
                {tr('إضافة بند')}
              </button>
              <Field
                label={tr('نسبة المحتجز %')}
                inputMode="decimal"
                value={retentionValue}
                onChange={(e) => setRetention(e.target.value)}
              />
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy}
                onClick={() => void saveContract()}
              >
                {tr('حفظ العقد')}
              </button>
            </div>
          ) : null}
          {invoicing ? (
            <div className="t-row">
              <Field
                label={tr('خصم من الدفعة المقدمة')}
                hint={tr('المتاح: {amount}', { amount: money(b.advanceAvailable) })}
                inputMode="decimal"
                value={advance}
                onChange={(e) => setAdvance(e.target.value)}
              />
              <button
                type="submit"
                className="t-btn t-btn-primary"
                disabled={busy || !ready || !Object.values(cumulative).some(Boolean)}
              >
                {tr('إنشاء مستخلص')}
              </button>
            </div>
          ) : null}
        </form>
        {b.claims.map((c) => (
          <p key={c.id}>
            <Link href={`/sales/invoices/${c.invoiceId}`}>
              {tr('مستخلص {n}', { n: c.number })} {c.invoiceNumber ?? tr('مسودة')}
            </Link>{' '}
            <span className="t-num">{money(c.total)}</span> · {tr('محتجز')}{' '}
            <span className="t-num">{money(c.retention)}</span> · {tr('دفعة مقدمة')}{' '}
            <span className="t-num">{money(c.advance)}</span>
          </p>
        ))}
        <p>
          {tr('المحتجز القائم')}: <span className="t-num">{money(b.retentionHeld)}</span>
        </p>
        {invoicing && Number(b.retentionHeld) > 0 ? (
          <div className="t-row">
            <Field
              label={tr('مبلغ الإفراج')}
              inputMode="decimal"
              value={releaseAmount}
              onChange={(e) => setReleaseAmount(e.target.value)}
            />
            <SelectField
              label={tr('رمز ضريبة بنسبة صفر')}
              value={releaseTax}
              onChange={(e) => setReleaseTax(e.target.value)}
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
              disabled={
                busy || !releaseAmount || !releaseTax || !target.warehouseId || !target.itemId
              }
              onClick={() =>
                void send(
                  'retention/release',
                  'POST',
                  { ...target, taxCodeId: releaseTax, amount: releaseAmount },
                  drafted,
                ).then((ok) => ok && setReleaseAmount(''))
              }
            >
              {tr('فاتورة الإفراج عن المحتجز')}
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}
