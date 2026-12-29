'use client';

import { add, compare, mul, roundToCurrency } from '@trova/money';
import { useId, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { journeyOf } from '../../lib/journey';
import { canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { trim } from '../../lib/claims';
import { latin, Messages, useAction, useMoney } from '../sales/common';
import { Dialog, Field } from '../ui';
import { ESTIMATES, type EstimateDetail } from './estimate-data';
import { CustomerFields } from './project-dialog';

interface Row {
  description: string;
  unit: string;
  qty: string;
  unitCost: string;
  unitPrice: string;
}

const EMPTY: Row = { description: '', unit: '', qty: '', unitCost: '', unitPrice: '' };
const QTY = /^\d{1,12}(\.\d{1,4})?$/;
const PRICE = /^\d{1,14}(\.\d{1,6})?$/;

const valid = (r: Row) =>
  Boolean(r.description.trim()) &&
  QTY.test(r.qty) &&
  compare(r.qty, '0') > 0 &&
  PRICE.test(r.unitCost) &&
  PRICE.test(r.unitPrice) &&
  compare(r.unitPrice, '0') > 0;

const touched = (r: Row) => Boolean(r.description || r.qty || r.unitCost || r.unitPrice || r.unit);

/** Writes an estimate, or edits an open one. */
export function EstimateDialog({
  estimate,
  onClose,
  onSaved,
}: {
  estimate?: EstimateDetail;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { access } = useSession();
  const { money, currency } = useMoney();
  const notesId = useId();
  const [head, setHead] = useState({
    customerId: estimate?.customerId ?? '',
    title: estimate?.title ?? '',
    date: estimate?.date ?? today(),
    validUntil: estimate?.validUntil ?? '',
    notes: estimate?.notes ?? '',
  });
  const [rows, setRows] = useState<Row[]>(
    estimate?.lines.map((l) => ({
      description: l.description,
      unit: l.unit ?? '',
      qty: trim(l.qty),
      unitCost: trim(l.unitCost),
      unitPrice: trim(l.unitPrice),
    })) ?? [EMPTY],
  );
  const { busy, error, run } = useAction();
  const set = (i: number, patch: Partial<Row>) =>
    setRows((all) => all.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const filled = rows.filter(touched);
  const badDates = Boolean(head.validUntil && head.validUntil < head.date);
  const ok =
    Boolean(head.customerId && head.title.trim() && head.date) &&
    !badDates &&
    filled.length > 0 &&
    filled.every(valid);
  const total = (key: 'unitCost' | 'unitPrice') =>
    add('0', ...filled.filter(valid).map((r) => roundToCurrency(mul(r.qty, r[key]), currency)));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!ok) return;
    const body = {
      customerId: head.customerId,
      title: head.title.trim(),
      date: head.date,
      validUntil: head.validUntil || null,
      notes: head.notes.trim() || null,
      lines: filled.map((r) => ({
        description: r.description.trim(),
        unit: r.unit.trim() || null,
        qty: r.qty,
        unitCost: r.unitCost,
        unitPrice: r.unitPrice,
      })),
    };
    await run(async () => {
      const r = await api<{ id: string }>(estimate ? `${ESTIMATES}/${estimate.id}` : ESTIMATES, {
        method: estimate ? 'PUT' : 'POST',
        body,
      });
      onSaved(r.id);
    });
  }

  return (
    <Dialog
      wide
      title={estimate ? tr('تعديل المقايسة') : tr('مقايسة جديدة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="estimate-form"
            className="t-btn t-btn-primary"
            disabled={busy || !ok}
          >
            {tr('حفظ')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      <form id="estimate-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <Field
          label={tr('وصف الأعمال')}
          maxLength={200}
          required
          value={head.title}
          onChange={(e) => setHead((h) => ({ ...h, title: e.target.value }))}
        />
        <CustomerFields
          value={head.customerId}
          current={null}
          onChange={(customerId) => setHead((h) => ({ ...h, customerId }))}
          quick={
            journeyOf(access.company.sector) !== null &&
            canCompany(access, 'sales.customers.manage')
          }
        />
        <Field
          label={tr('التاريخ')}
          type="date"
          value={head.date}
          onChange={(e) => setHead((h) => ({ ...h, date: e.target.value }))}
        />
        <Field
          label={tr('سارية حتى')}
          type="date"
          value={head.validUntil}
          error={badDates ? tr('قبل تاريخ المقايسة') : null}
          onChange={(e) => setHead((h) => ({ ...h, validUntil: e.target.value }))}
        />
        {rows.map((r, i) => (
          <div className="t-line" key={i}>
            <div className="t-line-fields">
              <div className="t-field is-wide">
                <label className="t-label" htmlFor={`est-${i}`}>
                  {tr('وصف البند {n}', { n: i + 1 })}
                </label>
                <input
                  id={`est-${i}`}
                  className="t-input"
                  maxLength={460}
                  value={r.description}
                  onChange={(e) => set(i, { description: e.target.value })}
                />
              </div>
              <Field
                label={tr('وحدة القياس')}
                maxLength={30}
                value={r.unit}
                onChange={(e) => set(i, { unit: e.target.value })}
              />
              <Field
                label={tr('الكمية')}
                inputMode="decimal"
                dir="ltr"
                value={r.qty}
                onChange={(e) => set(i, { qty: latin(e.target.value) })}
              />
              <Field
                label={tr('تكلفة الوحدة التقديرية')}
                inputMode="decimal"
                dir="ltr"
                value={r.unitCost}
                onChange={(e) => set(i, { unitCost: latin(e.target.value) })}
              />
              <Field
                label={tr('سعر البيع للوحدة')}
                inputMode="decimal"
                dir="ltr"
                value={r.unitPrice}
                onChange={(e) => set(i, { unitPrice: latin(e.target.value) })}
              />
            </div>
            <div className="t-row">
              {valid(r) ? (
                <span className="t-num t-muted">
                  {money(roundToCurrency(mul(r.qty, r.unitPrice), currency))}
                </span>
              ) : null}
              {rows.length > 1 ? (
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet t-push"
                  onClick={() => setRows(rows.filter((_, n) => n !== i))}
                >
                  {tr('حذف البند')}
                </button>
              ) : null}
            </div>
          </div>
        ))}
        <button
          type="button"
          className="t-btn t-btn-secondary"
          onClick={() => setRows([...rows, EMPTY])}
        >
          {tr('إضافة بند')}
        </button>
        <p>
          {tr('التكلفة التقديرية')} <b className="t-num">{money(total('unitCost'))}</b>
          {' · '}
          {tr('قيمة العرض')} <b className="t-num">{money(total('unitPrice'))}</b>
        </p>
        <div className="t-field">
          <label className="t-label" htmlFor={notesId}>
            {tr('شروط وملاحظات تظهر للعميل')}
          </label>
          <textarea
            id={notesId}
            className="t-textarea"
            maxLength={4000}
            value={head.notes}
            onChange={(e) => setHead((h) => ({ ...h, notes: e.target.value }))}
          />
        </div>
      </form>
    </Dialog>
  );
}
