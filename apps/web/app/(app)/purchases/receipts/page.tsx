'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { add, compare, sub } from '@trova/money';
import {
  ConfirmDialog,
  DialogButtons,
  Pending,
  RECEIPT_STATUS,
  StatusBadge,
  errorText,
  grid,
  isQty,
  money,
  useLoad,
} from '../../../../components/purchases/common';
import { packHint } from '../../../../components/sales/common';
import type {
  Order,
  OrderLine,
  OrderRow,
  Receipt,
  ReceiptRow,
} from '../../../../components/purchases/types';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';
import { tr } from '../../../../lib/i18n';

type Editing = { draft: Receipt | null; orderId: string };

function Receipts() {
  const { access } = useSession();
  const params = useSearchParams();
  const fromOrder = params.get('order');
  const create = can(access, 'purchases.receipts.create');
  const [editing, setEditing] = useState<Editing | null>(
    fromOrder && create ? { draft: null, orderId: fromOrder } : null,
  );
  const [showing, setShowing] = useState<string | null>(params.get('id'));
  const [notice, setNotice] = useState<string | null>(null);
  const search = useDocSearch();
  const fetchRows = (offset = 0) =>
    api<ReceiptRow[]>(
      search.url(`/v1/purchases/receipts?limit=200${offset ? `&offset=${offset}` : ''}`),
    );
  const list = useLoad(() => fetchRows(), search.key);
  const older = useMore(list.data, fetchRows);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('استلام البضاعة')}</h1>
          <p className="t-muted">
            {older.rows
              ? tr(
                  '{n}{value} سند',
                  { n: older.rows.length, value: older.hasMore ? '+' : '' },
                  older.rows.length === 1 ? 'one' : undefined,
                )
              : ' '}
          </p>
        </div>
        {create ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => {
                setNotice(null);
                setEditing({ draft: null, orderId: '' });
              }}
            >
              {tr('سند استلام جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        <DocSearch search={search} />
        {!older.rows ? (
          <Pending error={list.error} retry={list.reload} />
        ) : older.rows.length === 0 ? (
          <Empty title={tr('لا توجد سندات استلام')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('أمر الشراء')}</th>
                  <th>{tr('المورد')}</th>
                  <th>{tr('إذن التسليم')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={tr('عرض سند {number}', {
                          number:
                            r.number ??
                            tr('مسودة على {orderNumber}', { orderNumber: r.orderNumber }),
                        })}
                        onClick={() => {
                          setNotice(null);
                          setShowing(r.id);
                        }}
                      >
                        <span className="t-num">{r.number ?? tr('مسودة')}</span>
                      </button>
                    </td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td className="t-num">{r.orderNumber}</td>
                    <td>{r.supplierName}</td>
                    <td>{r.deliveryRef}</td>
                    <td>
                      <StatusBadge status={r.status} of={RECEIPT_STATUS} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
      {editing ? (
        <ReceiptEditor
          {...editing}
          onClose={() => setEditing(null)}
          onSaved={(id) => {
            setEditing(null);
            setNotice(tr('حُفظت مسودة الاستلام. رحّلها لإدخال البضاعة المخزون.'));
            setShowing(id);
            list.reload();
          }}
        />
      ) : null}
      {showing ? (
        <ReceiptView
          id={showing}
          onClose={() => setShowing(null)}
          onChanged={list.reload}
          onEdit={(draft) => {
            setShowing(null);
            setNotice(null);
            setEditing({ draft, orderId: draft.orderId });
          }}
        />
      ) : null}
    </>
  );
}

interface Entry {
  key: number;
  orderLineId: string;
  qty: string;
  lotCode: string;
  expiryDate: string;
}

let nextKey = 1;
const entry = (orderLineId: string, qty: string): Entry => ({
  key: nextKey++,
  orderLineId,
  qty,
  lotCode: '',
  expiryDate: '',
});

/** Everything still to come, ready to be corrected: a serial item gets a row for each piece. */
function suggested(order: Order): Entry[] {
  return order.lines
    .filter((l) => l.isStocked)
    .flatMap((l) => {
      const left = sub(l.qty, l.receivedQty);
      if (compare(left, '0') <= 0) return [];
      if (l.tracking !== 'serial') return [entry(l.id, left)];
      const pieces = Math.min(Math.floor(Number(left)), 50);
      return Array.from({ length: pieces }, () => entry(l.id, '1'));
    });
}

function ReceiptEditor({
  draft,
  orderId: initial,
  onClose,
  onSaved,
}: Editing & { onClose: () => void; onSaved: (id: string) => void }) {
  const [orderId, setOrderId] = useState(initial);
  const [date, setDate] = useState(draft?.date ?? today());
  const [deliveryRef, setDeliveryRef] = useState(draft?.deliveryRef ?? '');
  const [memo, setMemo] = useState(draft?.memo ?? '');
  // Null until the person changes something; then what they typed wins over the suggestion.
  const [edited, setEdited] = useState<Entry[] | null>(() =>
    draft
      ? draft.lines.map((l) => ({
          ...entry(l.orderLineId, l.qty),
          lotCode: l.lotCode ?? '',
          expiryDate: l.expiryDate ?? '',
        }))
      : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const orders = useLoad(() => api<OrderRow[]>('/v1/purchases/orders?status=confirmed&limit=200'));
  const source = useLoad(async () => {
    if (!orderId) return null;
    const order = await api<Order>(`/v1/purchases/orders/${orderId}`);
    return { order, suggestion: suggested(order) };
  }, orderId);

  const src = source.data?.order.id === orderId ? source.data : null;
  const entries = edited ?? src?.suggestion ?? [];
  const lines = new Map<string, OrderLine>(src?.order.lines.map((l) => [l.id, l]));
  const update = (key: number, patch: Partial<Entry>) =>
    setEdited(entries.map((e) => (e.key === key ? { ...e, ...patch } : e)));

  // A row left at zero, or a serial row with no number, is goods that did not arrive.
  const chosen = entries.filter((e) => {
    const qty = e.qty.trim();
    if (!qty || (isQty(qty) && compare(qty, '0') === 0)) return false;
    return lines.get(e.orderLineId)?.tracking !== 'serial' || !!e.lotCode.trim();
  });
  const taken = new Map<string, string>();
  for (const e of chosen) {
    if (isQty(e.qty.trim())) {
      taken.set(e.orderLineId, add(taken.get(e.orderLineId) ?? '0', e.qty.trim()));
    }
  }
  const left = (l: OrderLine) => sub(l.qty, l.receivedQty);
  const over = (l: OrderLine) => compare(taken.get(l.id) ?? '0', left(l)) > 0;
  const valid =
    !!src &&
    !!date &&
    chosen.length > 0 &&
    chosen.every((e) => {
      const line = lines.get(e.orderLineId);
      return (
        !!line &&
        isQty(e.qty.trim()) &&
        !over(line) &&
        (line.tracking === 'none' || !!e.lotCode.trim())
      );
    });

  async function save() {
    setBusy(true);
    setError(null);
    const body = {
      orderId,
      date,
      deliveryRef: deliveryRef.trim() || undefined,
      memo: memo.trim() || undefined,
      lines: chosen.map((e) => {
        const tracked = lines.get(e.orderLineId)!.tracking !== 'none';
        return {
          orderLineId: e.orderLineId,
          qty: e.qty.trim(),
          lotCode: tracked ? e.lotCode.trim() : undefined,
          expiryDate: tracked ? e.expiryDate || undefined : undefined,
        };
      }),
    };
    try {
      if (draft) {
        await api(`/v1/purchases/receipts/${draft.id}`, { method: 'PUT', body });
        onSaved(draft.id);
      } else {
        const r = await api<{ id: string }>('/v1/purchases/receipts', { method: 'POST', body });
        onSaved(r.id);
      }
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={draft ? tr('تعديل سند استلام') : tr('سند استلام جديد')}
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} onSave={save} disabled={busy || !valid} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!orders.data ? (
        <Pending error={orders.error} retry={orders.reload} />
      ) : (
        <>
          <div style={grid}>
            <SelectField
              label={tr('أمر الشراء')}
              value={orderId}
              disabled={!!draft}
              onChange={(e) => {
                setOrderId(e.target.value);
                setEdited(null);
              }}
            >
              <option value="">{tr('اختر الأمر')}</option>
              {src && !orders.data.some((o) => o.id === orderId) ? (
                <option value={orderId}>{src.order.number}</option>
              ) : null}
              {orders.data
                .filter((o) => o.id === orderId || (o.received && o.received !== 'full'))
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.number} · {o.supplierName}
                  </option>
                ))}
            </SelectField>
            <Field
              label={tr('تاريخ الاستلام')}
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <Field
              label={tr('رقم إذن التسليم (اختياري)')}
              value={deliveryRef}
              maxLength={80}
              onChange={(e) => setDeliveryRef(e.target.value)}
            />
            <Field
              label={tr('ملاحظات')}
              value={memo}
              maxLength={500}
              onChange={(e) => setMemo(e.target.value)}
            />
          </div>
          {!orderId ? null : !src ? (
            <Pending error={source.error} retry={source.reload} />
          ) : entries.length === 0 ? (
            <p className="t-muted">{tr('استُلمت كل بضاعة هذا الأمر.')}</p>
          ) : (
            <div className="t-tablewrap">
              <table className="t-table t-edit-lines">
                <thead>
                  <tr>
                    <th>{tr('الصنف')}</th>
                    <th className="n">{tr('المتبقي')}</th>
                    <th style={{ minWidth: 100 }}>{tr('المستلم الآن')}</th>
                    <th style={{ minWidth: 150 }}>{tr('التشغيلة أو الرقم التسلسلي')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e, i) => {
                    const l = lines.get(e.orderLineId);
                    if (!l) return null;
                    const n = i + 1;
                    const bad = (!!e.qty.trim() && !isQty(e.qty.trim())) || over(l);
                    return (
                      <tr key={e.key}>
                        <td className="c-wide">
                          {l.sku} {l.itemName}
                          {packHint(l.pack, l)}
                        </td>
                        <td className="n t-num" data-label={tr('المتبقي')}>
                          {left(l)}
                        </td>
                        <td data-label={tr('المستلم الآن')}>
                          <input
                            className="t-input t-num"
                            inputMode="decimal"
                            dir="ltr"
                            aria-label={tr('الكمية المستلمة، السطر {n}', { n })}
                            aria-invalid={bad ? true : undefined}
                            disabled={l.tracking === 'serial'}
                            value={e.qty}
                            onChange={(ev) => update(e.key, { qty: ev.target.value })}
                          />
                        </td>
                        <td>
                          {l.tracking === 'none' ? null : (
                            <>
                              <input
                                className="t-input"
                                aria-label={tr('رقم التشغيلة، السطر {n}', { n })}
                                placeholder={
                                  l.tracking === 'serial'
                                    ? tr('الرقم التسلسلي')
                                    : tr('رقم التشغيلة')
                                }
                                maxLength={80}
                                value={e.lotCode}
                                onChange={(ev) => update(e.key, { lotCode: ev.target.value })}
                              />
                              <input
                                type="date"
                                className="t-input"
                                aria-label={tr('تاريخ الانتهاء، السطر {n}', { n })}
                                value={e.expiryDate}
                                onChange={(ev) => update(e.key, { expiryDate: ev.target.value })}
                              />
                            </>
                          )}
                        </td>
                        <td>
                          {l.tracking === 'none' ? null : (
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              aria-label={tr('إضافة تشغيلة بعد السطر {n}', { n })}
                              onClick={() =>
                                setEdited([
                                  ...entries.slice(0, n),
                                  entry(l.id, l.tracking === 'serial' ? '1' : ''),
                                  ...entries.slice(n),
                                ])
                              }
                            >
                              {tr('+ تشغيلة')}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}

function ReceiptView({
  id,
  onClose,
  onChanged,
  onEdit,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
  onEdit: (draft: Receipt) => void;
}) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const doc = useLoad(() => api<Receipt>(`/v1/purchases/receipts/${id}`), id);
  const [asking, setAsking] = useState<'post' | 'delete' | 'reverse' | null>(null);
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const d = doc.data;

  async function run(action: 'post' | 'delete' | 'reverse') {
    setBusy(true);
    setError(null);
    const path = `/v1/purchases/receipts/${id}`;
    try {
      if (action === 'delete') {
        await api(path, { method: 'DELETE' });
        onChanged();
        onClose();
        return;
      }
      if (action === 'reverse') {
        await api(`${path}/reverse`, { method: 'POST', body: { date, reason: reason.trim() } });
        setDone(tr('عُكس السند، وخرجت البضاعة من المخزون.'));
      } else {
        const r = await api<{ number: string }>(`${path}/post`, { method: 'POST' });
        setDone(tr('رُحّل السند برقم {number}، ودخلت البضاعة المخزون.', { number: r.number }));
      }
      doc.reload();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
    setAsking(null);
  }

  if (asking === 'reverse') {
    return (
      <Dialog
        title={tr('عكس سند الاستلام')}
        onClose={() => setAsking(null)}
        footer={
          <DialogButtons
            onClose={() => setAsking(null)}
            onSave={() => void run('reverse')}
            disabled={busy || !date || !reason.trim()}
            label={tr('تأكيد عكس السند')}
          />
        }
      >
        <p>{tr('تخرج بضاعة السند كلها من المخزون، وترجع كمياتها إلى المتبقي في أمر الشراء.')}</p>
        <Field
          label={tr('تاريخ العكس')}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <Field
          label={tr('سبب العكس')}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
        />
      </Dialog>
    );
  }
  if (asking) {
    return (
      <ConfirmDialog
        title={asking === 'post' ? tr('ترحيل سند الاستلام') : tr('حذف المسودة')}
        confirm={asking === 'post' ? tr('تأكيد الترحيل') : tr('تأكيد الحذف')}
        danger={asking === 'delete'}
        busy={busy}
        onClose={() => setAsking(null)}
        onConfirm={() => void run(asking)}
      >
        {asking === 'post'
          ? tr('الترحيل يدخل البضاعة المخزون ويثبت القيد، ولا يمكن تعديل السند بعده.')
          : tr('تُحذف المسودة نهائيًا.')}
      </ConfirmDialog>
    );
  }

  return (
    <Dialog
      wide
      title={d?.number ? tr('سند استلام {number}', { number: d.number }) : tr('سند استلام')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          {d?.status === 'draft' && can(access, 'purchases.receipts.create') ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                onClick={() => setAsking('delete')}
              >
                {tr('حذف')}
              </button>
              <button type="button" className="t-btn t-btn-secondary" onClick={() => onEdit(d)}>
                {tr('تعديل')}
              </button>
            </>
          ) : null}
          {d?.status === 'draft' && can(access, 'purchases.receipts.post') ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAsking('post')}>
              {tr('ترحيل', undefined, 'post')}
            </button>
          ) : null}
          {d?.status === 'posted' && can(access, 'purchases.receipts.post') ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('reverse')}
            >
              {tr('عكس السند')}
            </button>
          ) : null}
          {d?.status === 'posted' && can(access, 'purchases.invoices.create') ? (
            <Link className="t-btn t-btn-primary" href={`/purchases/invoices?order=${d.orderId}`}>
              {tr('إنشاء فاتورة')}
            </Link>
          ) : null}
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {done ? <Alert tone="info" title={done} /> : null}
      {!d ? (
        <Pending error={doc.error} retry={doc.reload} />
      ) : (
        <>
          <p>
            <StatusBadge status={d.status} of={RECEIPT_STATUS} /> {formatDate(d.date)} ·{' '}
            {d.supplierName} {tr('· أمر')} <span className="t-num">{d.orderNumber}</span>
            {d.deliveryRef ? tr(' · إذن {deliveryRef}', { deliveryRef: d.deliveryRef }) : ''}
          </p>
          {d.memo ? <p>{d.memo}</p> : null}
          {d.reversal ? (
            <Alert
              tone="info"
              title={tr('عُكس بتاريخ {date}: {reason}', {
                date: formatDate(d.reversal.date),
                reason: d.reversal.reason,
              })}
            />
          ) : null}
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الصنف')}</th>
                  <th>{tr('التشغيلة')}</th>
                  <th className="n">{tr('الكمية')}</th>
                  {d.status === 'draft' ? null : <th className="n">{tr('القيمة')}</th>}
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.sku} {l.itemName}
                      {packHint(l.pack, l)}
                    </td>
                    <td className="t-num">{l.lotCode}</td>
                    <td className="n t-num">{l.qty}</td>
                    {d.status === 'draft' ? null : (
                      <td className="n t-num">{money(l.value, currency)}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {d.status === 'draft' ? null : (
            <p>
              {tr('قيمة البضاعة')} <b className="t-num">{money(d.value, currency)}</b>
            </p>
          )}
        </>
      )}
    </Dialog>
  );
}

export default function GoodsReceiptsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Receipts />
    </Suspense>
  );
}
