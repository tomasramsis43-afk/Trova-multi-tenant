'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { today } from '../../lib/ledger';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { can } from '../../lib/nav';
import { formatQty, isQty, latin } from '../inventory/common';
import { DialogButtons, grid, money, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  FailureAlert,
  isOpen,
  MNT,
  useMntAccess,
  useMntSave,
  type Options,
  type Order,
  type PartIssue,
  type PartsItem,
} from './data';
import { tr } from '../../lib/i18n';

/** Spare parts taken out of stock for one order, with issuing and returning. */
export function PartsSection({ order, onChanged }: { order: Order; onChanged: () => void }) {
  const { access, partsOn } = useMntAccess();
  const [issuing, setIssuing] = useState(false);
  const [returning, setReturning] = useState<PartIssue | null>(null);
  const currency = access.company.baseCurrency;
  const allowed = order.can.parts && partsOn;
  const editable = allowed && isOpen(order.status);
  const journal = access.modules.includes('accounting') && can(access, 'accounting.journal.view');
  if (!order.parts.length && !order.can.parts) return null;
  const done = () => {
    setIssuing(false);
    setReturning(null);
    onChanged();
  };

  return (
    <section className="t-panel" aria-label={tr('قطع الغيار')}>
      <div className="t-panel-h">
        <h2>{tr('قطع الغيار')}</h2>
        {editable ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-btn-sm t-push"
            onClick={() => setIssuing(true)}
          >
            {tr('صرف قطع غيار', undefined, 'do')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        {!partsOn ? (
          <p className="t-muted">{tr('صرف قطع الغيار يحتاج تفعيل قسمي المخزون والمحاسبة.')}</p>
        ) : null}
        {order.parts.length === 0 ? <p className="t-muted">{tr('لم تُصرف قطع غيار.')}</p> : null}
        {allowed && order.status === 'done' && order.parts.some((p) => !p.returnedOn) ? (
          <p className="t-muted">{tr('لإرجاع قطعة أعد فتح الأمر أولًا.')}</p>
        ) : null}
        {order.parts.map((p) => (
          <div key={p.id} className="mnt-issue">
            <div className="t-row" style={{ flexWrap: 'wrap' }}>
              <b className="t-num">{formatDate(p.date)}</b>
              <span>{p.warehouse.name}</span>
              {p.cost !== null ? <span className="t-num">{money(p.cost, currency)}</span> : null}
              {p.returnedOn ? (
                <span className="t-badge is-warn">
                  {tr('أُرجعت {date}', { date: formatDate(p.returnedOn) })}
                </span>
              ) : editable ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm t-push"
                  onClick={() => setReturning(p)}
                >
                  {tr('إرجاع')}
                </button>
              ) : null}
            </div>
            <ul>
              {p.lines.map((l, i) => (
                <li key={i}>
                  {l.nameAr}: <span className="t-num">{formatQty(l.qty)}</span> {l.baseUnit}
                  {l.lotCode ? <span className="t-muted"> ({l.lotCode})</span> : null}
                  {Number(l.returnedQty) && !p.returnedOn ? (
                    <span className="t-muted">
                      {' '}
                      {tr('أُرجع منها {qty}', { qty: formatQty(l.returnedQty) })}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            {p.returnReason ? (
              <p className="t-muted">{tr('سبب الإرجاع: {reason}', { reason: p.returnReason })}</p>
            ) : null}
            {journal && p.entries.length ? (
              <p className="t-row">
                {p.entries.map((e) => (
                  <Link key={e.id} href={`/accounting/journal/${e.id}`}>
                    {tr('القيد')} <span className="t-num">{e.number}</span>
                  </Link>
                ))}
              </p>
            ) : null}
          </div>
        ))}
      </div>
      {issuing ? (
        <IssueDialog order={order} onClose={() => setIssuing(false)} onDone={done} />
      ) : null}
      {returning ? (
        <ReturnDialog
          order={order}
          issue={returning}
          onClose={() => setReturning(null)}
          onDone={done}
        />
      ) : null}
    </section>
  );
}

interface Line {
  item: PartsItem;
  qty: string;
  lotCode: string;
}

function IssueDialog({
  order,
  onClose,
  onDone,
}: {
  order: Order;
  onClose: () => void;
  onDone: () => void;
}) {
  const options = useLoad(() => api<Options>(`${MNT}/options`), '', MAINTENANCE_ERRORS);
  const [warehouse, setWarehouse] = useState('');
  const [date, setDate] = useState(today());
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  // One per dialog: however often it is pressed, the parts leave the stock once.
  const [requestId] = useState(() => crypto.randomUUID());
  const { busy, failure, save } = useMntSave(
    new Map(lines.map((l) => [l.item.itemId, l.item.nameAr])),
  );
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const warehouses = options.data?.warehouses ?? [];
  const warehouseId = warehouse || (warehouses.length === 1 ? warehouses[0]!.id : '');
  // The server refuses an empty search, so it is sent only when typed.
  const query = warehouseId
    ? new URLSearchParams({ warehouseId, ...(search ? { q: search } : {}) }).toString()
    : '';
  const found = useLoad(
    async () => ({
      query,
      items: query ? await api<PartsItem[]>(`${MNT}/parts-items?${query}`) : [],
    }),
    query,
    MAINTENANCE_ERRORS,
  );
  const items = found.data?.query === query ? found.data.items : null;

  const keys = lines.map((l) => `${l.item.itemId}|${l.lotCode}`);
  const problem =
    new Set(keys).size !== keys.length
      ? tr('الصنف مكرر بنفس التشغيلة.')
      : lines.some((l) => l.item.tracking !== 'none' && !l.lotCode)
        ? tr('اختر التشغيلة أو الرقم التسلسلي.')
        : null;
  const valid = Boolean(
    warehouseId && date && lines.length && !problem && lines.every((l) => isQty(l.qty)),
  );
  const change = (index: number, patch: Partial<Line>) =>
    setLines((all) => all.map((l, i) => (i === index ? { ...l, ...patch } : l)));

  // A lost answer may hide parts already issued, so closing after a failure reads the order again.
  // While it is being sent the window stays, so that nobody starts a second one meanwhile.
  const close = busy ? () => {} : failure ? onDone : onClose;

  const submit = () =>
    save(async () => {
      await api(`${MNT}/orders/${order.id}/parts`, {
        method: 'POST',
        body: {
          requestId,
          warehouseId,
          date,
          lines: lines.map((l) => ({
            itemId: l.item.itemId,
            qty: l.qty,
            lotCode: l.lotCode || undefined,
          })),
        },
      });
      onDone();
    });

  return (
    <Dialog
      wide
      title={tr('صرف قطع غيار', undefined, 'do')}
      onClose={close}
      footer={
        <DialogButtons
          onClose={close}
          label={tr('تأكيد الصرف')}
          disabled={busy || !valid}
          onSave={() => void submit()}
        />
      }
    >
      <FailureAlert failure={failure} />
      {!options.data ? (
        <Pending error={options.error} retry={options.reload} />
      ) : (
        <>
          <div style={grid}>
            <SelectField
              label={tr('المستودع')}
              value={warehouseId}
              onChange={(e) => {
                setWarehouse(e.target.value);
                setLines([]);
              }}
            >
              <option value="">{tr('اختر مستودعًا')}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('تاريخ الصرف', undefined, 'issue')}
              type="date"
              max={today()}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          {warehouseId ? (
            <>
              <Field
                label={tr('بحث عن صنف')}
                type="search"
                placeholder={tr('اسم الصنف أو رمزه')}
                maxLength={100}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              {found.error ? <Alert tone="bad" title={found.error} /> : null}
              {items?.length === 0 ? (
                <span className="t-muted">{tr('لا يوجد صنف مطابق')}</span>
              ) : null}
              <div className="t-row mnt-hits">
                {items?.map((i) => (
                  <button
                    key={i.itemId}
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    onClick={() => setLines((all) => [...all, { item: i, qty: '1', lotCode: '' }])}
                  >
                    {i.sku} {i.nameAr} ({formatQty(i.onHand)})
                  </button>
                ))}
              </div>
            </>
          ) : null}
          {warehouseId && order.planParts?.length && !lines.length ? (
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-sm"
              disabled={busy}
              onClick={() =>
                void save(async () => {
                  const picked: Line[] = [];
                  const missed: string[] = [];
                  for (const p of order.planParts!) {
                    const hits = await api<PartsItem[]>(
                      `${MNT}/parts-items?${new URLSearchParams({ warehouseId, q: p.sku })}`,
                    );
                    const item = hits.find((i) => i.itemId === p.itemId);
                    // A tracked part still needs its lot picked.
                    if (!item) missed.push(p.nameAr);
                    else if (item.tracking === 'serial') {
                      for (let n = 0; n < Number(p.qty); n += 1) {
                        picked.push({ item, qty: '1', lotCode: '' });
                      }
                    } else picked.push({ item, qty: p.qty, lotCode: '' });
                  }
                  setLines(picked);
                  setMissing(missed);
                })
              }
            >
              {tr('إضافة قطع الخطة ({parts})', {
                parts: order.planParts.map((p) => `${p.nameAr} × ${p.qty}`).join(' · '),
              })}
            </button>
          ) : null}
          {missing.length ? (
            <Alert
              tone="warn"
              title={tr('لم تُضف من قطع الخطة: {names}', { names: missing.join(' · ') })}
            />
          ) : null}
          {lines.map((l, i) => (
            <div key={i} style={grid}>
              <Field
                label={tr('كمية {nameAr} ({baseUnit})', {
                  nameAr: l.item.nameAr,
                  baseUnit: l.item.baseUnit,
                })}
                inputMode="decimal"
                dir="ltr"
                readOnly={l.item.tracking === 'serial'}
                value={l.qty}
                error={l.qty && !isQty(l.qty) ? tr('كمية غير صحيحة') : null}
                onChange={(e) => change(i, { qty: latin(e.target.value) })}
              />
              {l.item.tracking !== 'none' ? (
                <SelectField
                  label={tr('تشغيلة {nameAr}', { nameAr: l.item.nameAr })}
                  value={l.lotCode}
                  onChange={(e) => change(i, { lotCode: e.target.value })}
                >
                  <option value="">{tr('اختر التشغيلة')}</option>
                  {l.item.lots.map((lot) => (
                    <option key={lot.code} value={lot.code}>
                      {lot.code} ({formatQty(lot.qty)})
                    </option>
                  ))}
                </SelectField>
              ) : null}
              <button
                type="button"
                className="t-btn t-btn-danger-quiet t-btn-sm"
                style={{ alignSelf: 'end', justifySelf: 'start' }}
                onClick={() => setLines((all) => all.filter((_, at) => at !== i))}
              >
                {tr('حذف السطر')}
              </button>
            </div>
          ))}
          {problem ? <p className="t-muted">{problem}</p> : null}
        </>
      )}
    </Dialog>
  );
}

function ReturnDialog({
  order,
  issue,
  onClose,
  onDone,
}: {
  order: Order;
  issue: PartIssue;
  onClose: () => void;
  onDone: () => void;
}) {
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  // Empty everywhere means all that is still out.
  const [qty, setQty] = useState<Record<number, string>>({});
  const { busy, failure, save } = useMntSave();
  const lines = issue.lines.flatMap((l) =>
    qty[l.lineNo] ? [{ lineNo: l.lineNo, qty: qty[l.lineNo]! }] : [],
  );
  const issued = issue.date.slice(0, 10);
  return (
    <Dialog
      title={tr('إرجاع قطع الغيار')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تأكيد الإرجاع')}
          disabled={busy || !date || date < issued || lines.some((l) => !isQty(l.qty))}
          onSave={() =>
            void save(async () => {
              await api(`${MNT}/orders/${order.id}/parts/${issue.id}/return`, {
                method: 'POST',
                body: {
                  date,
                  reason: reason.trim() || undefined,
                  ...(lines.length ? { lines } : {}),
                },
              });
              onDone();
            })
          }
        />
      }
    >
      <p style={{ margin: 0 }}>
        {tr('ترجع الأصناف إلى المخزون بتكلفتها ويُرحَّل قيد عكسي. اترك الكميات فارغة لإرجاع الكل.')}
      </p>
      <FailureAlert failure={failure} />
      {issue.lines
        .filter((l) => Number(l.qty) > Number(l.returnedQty))
        .map((l) => (
          <Field
            key={l.lineNo}
            label={tr('كمية {nameAr} ({baseUnit})', { nameAr: l.nameAr, baseUnit: l.baseUnit })}
            inputMode="decimal"
            dir="ltr"
            value={qty[l.lineNo] ?? ''}
            onChange={(e) => setQty((all) => ({ ...all, [l.lineNo]: latin(e.target.value) }))}
          />
        ))}
      <Field
        label={tr('تاريخ الإرجاع')}
        type="date"
        min={issued}
        max={today()}
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <Field
        label={tr('السبب (اختياري)')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
