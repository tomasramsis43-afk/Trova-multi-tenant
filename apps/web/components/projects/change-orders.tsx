'use client';

import { add, compare, mul, roundToCurrency, sub } from '@trova/money';
import { useState } from 'react';
import { api } from '../../lib/api';
import { isValueLine, trim, valueLine } from '../../lib/claims';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import {
  ConfirmDialog,
  latin,
  Messages,
  qtyText,
  useAction,
  useLoad,
  useMoney,
} from '../sales/common';
import { Dialog, Field, Loading } from '../ui';
import type { Billing } from './billing-data';

interface Line {
  contractLineId: string | null;
  description: string;
  oldQty: string | null;
  qty: string;
  unitPrice: string;
  value: string;
}

interface Order {
  id: string;
  number: number;
  date: string;
  title: string;
  reference: string | null;
  status: 'draft' | 'approved';
  value: string;
  lines: Line[];
}

interface Changes {
  original: string;
  approved: string;
  revised: string;
  rows: Order[];
}

const QTY = /^\d{1,12}(\.\d{1,4})?$/;
const PRICE = /^\d{1,14}(\.\d{1,6})?$/;
const VALUE = /^\d{1,12}(\.\d{1,4})?$/;

/** The contract's change orders: drafts, and what the client has approved. */
export function ChangeOrders({
  base,
  contract,
  manage,
  onChanged,
}: {
  base: string;
  contract: Billing['contract'];
  manage: boolean;
  onChanged: () => void;
}) {
  const { money } = useMoney();
  const data = useLoad(() => api<Changes>(`${base}/changes`), `${base}|${contract.length}`);
  const { busy, error, run } = useAction();
  const [editing, setEditing] = useState<Order | 'new' | null>(null);
  const [asking, setAsking] = useState<{ order: Order; action: 'approve' | 'delete' } | null>(null);

  const done = () => {
    setEditing(null);
    setAsking(null);
    data.reload();
    onChanged();
  };
  async function act() {
    if (!asking) return;
    const { order, action } = asking;
    const ok = await run(async () => {
      await api(`${base}/changes/${order.id}${action === 'approve' ? '/approve' : ''}`, {
        method: action === 'approve' ? 'POST' : 'DELETE',
      });
    });
    setAsking(null);
    if (ok) done();
  }

  const c = data.data;
  return (
    <section className="t-panel" aria-labelledby="h-changes">
      <div className="t-panel-b t-stack">
        <div className="t-row">
          <h2 id="h-changes">{tr('أوامر التغيير')}</h2>
          {manage ? (
            <button
              type="button"
              className="t-btn t-btn-secondary t-push"
              onClick={() => setEditing('new')}
            >
              {tr('أمر تغيير جديد')}
            </button>
          ) : null}
        </div>
        <Messages error={error ?? data.error} />
        {!c ? (
          data.error ? null : (
            <Loading />
          )
        ) : (
          <>
            <p>
              {tr('قيمة العقد الأصلية')} <b className="t-num">{money(c.original)}</b>
              {' · '}
              {tr('أوامر التغيير المعتمدة')} <b className="t-num">{money(c.approved)}</b>
              {' · '}
              {tr('قيمة العقد المعدلة')} <b className="t-num">{money(c.revised)}</b>
            </p>
            {c.rows.length ? (
              <ul className="t-rows">
                {c.rows.map((o) => (
                  <li key={o.id}>
                    <span className="t-grow">
                      <b>
                        {o.number}. {o.title}
                      </b>{' '}
                      <span className="t-muted">
                        <span className="t-num">{formatDate(o.date)}</span> {o.reference}
                      </span>
                      {o.lines.map((l, i) => (
                        <span key={i} className="t-muted" style={{ display: 'block' }}>
                          {l.description}:{' '}
                          <span className="t-num">
                            {l.contractLineId && l.oldQty !== null
                              ? `${qtyText(l.oldQty)} ← ${qtyText(l.qty)}`
                              : qtyText(l.qty)}
                          </span>{' '}
                          (<span className="t-num">{money(l.value)}</span>)
                        </span>
                      ))}
                    </span>
                    <span className="t-num">{money(o.value)}</span>
                    <span className={`t-badge ${o.status === 'approved' ? 'is-ok' : 'is-warn'}`}>
                      {o.status === 'approved' ? tr('معتمد') : tr('مسودة')}
                    </span>
                    {manage && o.status === 'draft' ? (
                      <span className="t-row">
                        <button
                          type="button"
                          className="t-btn t-btn-primary"
                          onClick={() => setAsking({ order: o, action: 'approve' })}
                        >
                          {tr('اعتماد')}
                        </button>
                        <button
                          type="button"
                          className="t-btn t-btn-secondary"
                          onClick={() => setEditing(o)}
                        >
                          {tr('تعديل')}
                        </button>
                        <button
                          type="button"
                          className="t-btn t-btn-danger-quiet"
                          onClick={() => setAsking({ order: o, action: 'delete' })}
                        >
                          {tr('حذف')}
                        </button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </div>
      {editing ? (
        <ChangeDialog
          base={base}
          contract={contract}
          order={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={done}
        />
      ) : null}
      {asking ? (
        <ConfirmDialog
          title={asking.action === 'approve' ? tr('اعتماد أمر التغيير') : tr('حذف أمر التغيير')}
          confirm={asking.action === 'approve' ? tr('اعتماد') : tr('نعم، احذفه')}
          danger={asking.action === 'delete'}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void act()}
        >
          {asking.action === 'approve'
            ? tr('اعتمده بعد موافقة العميل. يتغير العقد وقيمته، ولا يُعدَّل الأمر أو يُحذف بعدها.')
            : tr('تُحذف المسودة، ولا يتغير العقد.')}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

interface NewItem {
  description: string;
  byQty: boolean;
  value: string;
  qty: string;
  unitPrice: string;
}

const BLANK: NewItem = { description: '', byQty: false, value: '', qty: '', unitPrice: '' };

const itemTouched = (r: NewItem) => Boolean(r.description || r.value || r.qty || r.unitPrice);
const itemValid = (r: NewItem) =>
  Boolean(r.description.trim()) &&
  (r.byQty
    ? QTY.test(r.qty) && compare(r.qty, '0') > 0 && PRICE.test(r.unitPrice)
    : VALUE.test(r.value) && compare(r.value, '0') > 0);

function ChangeDialog({
  base,
  contract,
  order,
  onClose,
  onSaved,
}: {
  base: string;
  contract: Billing['contract'];
  order?: Order;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { money, currency } = useMoney();
  const [title, setTitle] = useState(order?.title ?? '');
  const [date, setDate] = useState(order?.date ?? today());
  const [reference, setReference] = useState(order?.reference ?? '');
  // New quantities by contract line: absent means the line stays as it is.
  const [moved, setMoved] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (order?.lines ?? []).flatMap((l) =>
        l.contractLineId ? [[l.contractLineId, trim(l.qty)]] : [],
      ),
    ),
  );
  const [added, setAdded] = useState<NewItem[]>(() =>
    (order?.lines ?? [])
      .filter((l) => !l.contractLineId)
      .map((l) => ({
        description: l.description,
        byQty: !isValueLine(l.qty),
        value: isValueLine(l.qty) ? trim(mul(l.qty, l.unitPrice)) : '',
        qty: trim(l.qty),
        unitPrice: trim(l.unitPrice),
      })),
  );
  const { busy, error, run } = useAction();

  const changedLines = contract.filter(
    (l) => moved[l.id] !== undefined && moved[l.id] !== '' && moved[l.id] !== trim(l.qty),
  );
  const badQty = changedLines.filter(
    (l) => !QTY.test(moved[l.id]!) || compare(moved[l.id]!, l.claimedQty) < 0,
  );
  const items = added.filter(itemTouched);
  const ok =
    Boolean(title.trim() && date) &&
    changedLines.length + items.length > 0 &&
    badQty.length === 0 &&
    items.every(itemValid);

  const worth = (qty: string, price: string) => roundToCurrency(mul(qty, price), currency);
  const total = ok
    ? add(
        '0',
        ...changedLines.map((l) =>
          sub(worth(moved[l.id]!, l.unitPrice), worth(l.qty, l.unitPrice)),
        ),
        ...items.map((r) => (r.byQty ? worth(r.qty, r.unitPrice) : r.value)),
      )
    : null;

  const setItem = (i: number, patch: Partial<NewItem>) =>
    setAdded((all) => all.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  async function save() {
    const body = {
      date,
      title: title.trim(),
      reference: reference.trim() || null,
      lines: [
        ...changedLines.map((l) => ({ contractLineId: l.id, qty: moved[l.id]! })),
        ...items.map((r) => ({
          description: r.description.trim(),
          ...(r.byQty ? { qty: r.qty, unitPrice: r.unitPrice } : valueLine(r.value)),
        })),
      ],
    };
    const done = await run(async () => {
      await api(order ? `${base}/changes/${order.id}` : `${base}/changes`, {
        method: order ? 'PUT' : 'POST',
        body,
      });
    });
    if (done) onSaved();
  }

  return (
    <Dialog
      wide
      title={order ? tr('تعديل أمر التغيير') : tr('أمر تغيير جديد')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !ok}
            onClick={() => void save()}
          >
            {tr('حفظ مسودة')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      <Field
        label={tr('موضوع التغيير')}
        maxLength={200}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <Field
        label={tr('التاريخ')}
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <Field
        label={tr('مرجع العميل (اختياري)')}
        maxLength={100}
        value={reference}
        onChange={(e) => setReference(e.target.value)}
      />
      <h3>{tr('تعديل بنود العقد')}</h3>
      {contract.map((l) =>
        isValueLine(l.qty) ? (
          <label className="t-check-row" key={l.id}>
            <input
              type="checkbox"
              checked={moved[l.id] === '0'}
              disabled={compare(l.claimedQty, '0') > 0}
              onChange={(e) => setMoved((m) => ({ ...m, [l.id]: e.target.checked ? '0' : '' }))}
            />
            {tr('إلغاء البند: {name}', { name: l.description })}
          </label>
        ) : (
          <Field
            key={l.id}
            label={tr('الكمية الجديدة: {name}', { name: l.description })}
            hint={tr('الحالية {now}، المستخلص {claimed}', {
              now: qtyText(l.qty),
              claimed: qtyText(l.claimedQty),
            })}
            inputMode="decimal"
            dir="ltr"
            value={moved[l.id] ?? ''}
            error={badQty.includes(l) ? tr('أقل من المستخلص أو غير صحيحة') : null}
            onChange={(e) => setMoved((m) => ({ ...m, [l.id]: latin(e.target.value) }))}
          />
        ),
      )}
      <h3>{tr('بنود جديدة')}</h3>
      {added.map((r, i) => (
        <div className="t-line" key={i}>
          <div className="t-line-fields">
            <Field
              label={tr('وصف البند {n}', { n: i + 1 })}
              maxLength={500}
              value={r.description}
              onChange={(e) => setItem(i, { description: e.target.value })}
            />
            {r.byQty ? (
              <>
                <Field
                  label={tr('الكمية')}
                  inputMode="decimal"
                  dir="ltr"
                  value={r.qty}
                  onChange={(e) => setItem(i, { qty: latin(e.target.value) })}
                />
                <Field
                  label={tr('سعر الوحدة')}
                  inputMode="decimal"
                  dir="ltr"
                  value={r.unitPrice}
                  onChange={(e) => setItem(i, { unitPrice: latin(e.target.value) })}
                />
              </>
            ) : (
              <Field
                label={tr('القيمة')}
                inputMode="decimal"
                dir="ltr"
                value={r.value}
                onChange={(e) => setItem(i, { value: latin(e.target.value) })}
              />
            )}
          </div>
          <div className="t-row">
            <label className="t-check-row">
              <input
                type="checkbox"
                checked={r.byQty}
                onChange={(e) => setItem(i, { byQty: e.target.checked })}
              />
              {tr('بالكمية والسعر')}
            </label>
            <button
              type="button"
              className="t-btn t-btn-danger-quiet t-push"
              onClick={() => setAdded(added.filter((_, n) => n !== i))}
            >
              {tr('حذف البند')}
            </button>
          </div>
        </div>
      ))}
      <button
        type="button"
        className="t-btn t-btn-secondary"
        onClick={() => setAdded([...added, BLANK])}
      >
        {tr('إضافة بند')}
      </button>
      {total !== null ? (
        <p>
          {tr('أثر الأمر على قيمة العقد')} <b className="t-num">{money(total)}</b>
        </p>
      ) : null}
    </Dialog>
  );
}
