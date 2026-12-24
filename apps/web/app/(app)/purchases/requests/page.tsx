'use client';

import { QtyPaper } from '../../../../components/print/qty-paper';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  ItemFinder,
  ItemSelect,
  latin,
  useItems,
  type Item,
  type Warehouse,
} from '../../../../components/inventory/common';
import { MoreRows, useMore } from '../../../../components/paged';
import {
  ConfirmDialog,
  Pending,
  errorText,
  isPrice,
  isQty,
  money,
  useLoad,
} from '../../../../components/purchases/common';
import type { Supplier } from '../../../../components/purchases/types';
import { Alert, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';
import { tr } from '../../../../lib/i18n';

const STATUS = {
  draft: { text: 'مسودة', tone: '' },
  submitted: { text: 'بانتظار الاعتماد', tone: 'is-warn' },
  approved: { text: 'معتمد', tone: 'is-info' },
  ordered: { text: 'صدر أمر شراء', tone: 'is-ok' },
  rejected: { text: 'مرفوض', tone: 'is-bad' },
  cancelled: { text: 'ملغي', tone: 'is-bad' },
};

interface Row {
  id: string;
  number: string | null;
  status: keyof typeof STATUS;
  date: string;
  neededDate: string | null;
  lineCount: number;
  quoteCount: number;
}
interface Price {
  requestLineId: string;
  unitPrice: string;
  taxCodeId: string;
}
interface Quote {
  id: string;
  supplierId: string;
  supplierName: string;
  date: string;
  validUntil: string | null;
  prices: Price[];
  netTotal: string;
}
interface Detail {
  id: string;
  number: string | null;
  status: keyof typeof STATUS;
  date: string;
  neededDate: string | null;
  warehouseId: string;
  memo: string | null;
  rejectReason: string | null;
  createdBy: string;
  order: { id: string; number: string | null; status: string } | null;
  lines: {
    id: string;
    itemId: string;
    sku: string;
    itemName: string;
    description: string | null;
    qty: string;
  }[];
  quotes: Quote[] | null;
}

const Badge = ({ status }: { status: keyof typeof STATUS }) => (
  <span className={`t-badge ${STATUS[status].tone}`}>{tr(STATUS[status].text)}</span>
);

type View =
  { kind: 'list' } | { kind: 'edit'; draft: Detail | null } | { kind: 'show'; id: string };

export default function RequestsPage() {
  const { access } = useSession();
  const [view, setView] = useState<View>({ kind: 'list' });
  const [status, setStatus] = useState('');
  const search = useDocSearch();
  const fetchRows = (offset = 0) =>
    api<Row[]>(
      search.url(
        `/v1/purchases/requests?limit=200${status ? `&status=${status}` : ''}${offset ? `&offset=${offset}` : ''}`,
      ),
    );
  const list = useLoad(() => fetchRows(), `${status}|${search.key}`);
  const older = useMore(list.data, fetchRows);
  const back = () => {
    setView({ kind: 'list' });
    list.reload();
  };

  if (view.kind === 'edit') {
    return (
      <Editor draft={view.draft} onCancel={back} onDone={(id) => setView({ kind: 'show', id })} />
    );
  }
  if (view.kind === 'show') {
    return (
      <RequestView
        id={view.id}
        onBack={back}
        onEdit={(draft) => setView({ kind: 'edit', draft })}
      />
    );
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('طلبات الشراء')}</h1>
          <p className="t-muted">{tr('ما تحتاجه الشركة قبل تسعيره من الموردين')}</p>
        </div>
        {can(access, 'purchases.requests.create') ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setView({ kind: 'edit', draft: null })}
            >
              {tr('طلب جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <select
            className="t-select"
            aria-label={tr('تصفية حسب الحالة')}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">{tr('كل الحالات')}</option>
            {Object.entries(STATUS).map(([value, s]) => (
              <option key={value} value={value}>
                {tr(s.text)}
              </option>
            ))}
          </select>
        </div>
        <DocSearch search={search} />
        {!older.rows ? (
          <Pending error={list.error} retry={list.reload} />
        ) : older.rows.length === 0 ? (
          <Empty title={tr('لا توجد طلبات')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('مطلوب قبل')}</th>
                  <th className="n">{tr('الأصناف')}</th>
                  <th className="n">{tr('العروض')}</th>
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
                        aria-label={tr('عرض طلب {number}', {
                          number: r.number ?? formatDate(r.date),
                        })}
                        onClick={() => setView({ kind: 'show', id: r.id })}
                      >
                        {r.number ?? tr('مسودة')}
                      </button>
                    </td>
                    <td>{formatDate(r.date)}</td>
                    <td>{r.neededDate ? formatDate(r.neededDate) : ''}</td>
                    <td className="n t-num">{r.lineCount}</td>
                    <td className="n t-num">{r.quoteCount}</td>
                    <td>
                      <Badge status={r.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
    </>
  );
}

interface Line {
  key: number;
  itemId: string;
  qty: string;
  description: string;
}
let nextKey = 0;
const blank = (itemId = ''): Line => ({ key: nextKey++, itemId, qty: '', description: '' });

function Editor({
  draft,
  onCancel,
  onDone,
}: {
  draft: Detail | null;
  onCancel: () => void;
  onDone: (id: string) => void;
}) {
  const warehouses = useLoad<Warehouse[]>(() => api('/v1/inventory/warehouses'));
  const { items, search, error: itemsError } = useItems();
  const [warehouseId, setWarehouseId] = useState(draft?.warehouseId ?? '');
  const [date, setDate] = useState(draft?.date ?? today());
  const [neededDate, setNeededDate] = useState(draft?.neededDate ?? '');
  const [memo, setMemo] = useState(draft?.memo ?? '');
  const [lines, setLines] = useState<Line[]>(() =>
    draft
      ? draft.lines.map((l) => ({
          key: nextKey++,
          itemId: l.itemId,
          qty: l.qty,
          description: l.description ?? '',
        }))
      : [blank()],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const used = lines.filter((l) => l.itemId || l.qty);
  const valid =
    !!warehouseId &&
    !!date &&
    used.length > 0 &&
    used.every((l) => l.itemId && isQty(latin(l.qty)) && Number(latin(l.qty)) > 0);
  const set = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const add = (item: Item) =>
    setLines((ls) => [...ls.filter((l) => l.itemId || l.qty), blank(item.id)]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    const body = {
      warehouseId,
      date,
      ...(neededDate ? { neededDate } : {}),
      ...(memo.trim() ? { memo: memo.trim() } : {}),
      lines: used.map((l) => ({
        itemId: l.itemId,
        qty: latin(l.qty),
        ...(l.description.trim() ? { description: l.description.trim() } : {}),
      })),
    };
    try {
      if (draft) {
        await api(`/v1/purchases/requests/${draft.id}`, { method: 'PUT', body });
        onDone(draft.id);
      } else {
        const r = await api<{ id: string }>('/v1/purchases/requests', { method: 'POST', body });
        onDone(r.id);
      }
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const loadError = warehouses.error ?? itemsError;
  if (!warehouses.data) return <Pending error={loadError} retry={warehouses.reload} />;

  return (
    <form onSubmit={submit} noValidate>
      <div className="t-ph">
        <h1>{draft ? tr('تعديل طلب شراء') : tr('طلب شراء جديد')}</h1>
      </div>
      {(error ?? loadError) ? <Alert tone="bad" title={error ?? loadError!} /> : null}
      <section className="t-panel">
        <div
          className="t-panel-b"
          style={{
            display: 'grid',
            gap: 12,
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          }}
        >
          <SelectField
            label={tr('المستودع')}
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
          >
            <option value="">{tr('اختر مستودعًا')}</option>
            {warehouses.data
              .filter((w) => w.isActive || w.id === warehouseId)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} {w.nameAr}
                </option>
              ))}
          </SelectField>
          <Field
            label={tr('التاريخ')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <Field
            label={tr('مطلوب قبل (اختياري)')}
            type="date"
            value={neededDate}
            onChange={(e) => setNeededDate(e.target.value)}
          />
          <Field
            label={tr('البيان')}
            value={memo}
            maxLength={500}
            onChange={(e) => setMemo(e.target.value)}
          />
        </div>
        <div className="t-panel-b">
          <ItemFinder search={search} onPick={add} />
        </div>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th style={{ minWidth: 200 }}>{tr('الصنف')}</th>
                <th style={{ minWidth: 100 }}>{tr('الكمية')}</th>
                <th style={{ minWidth: 200 }}>{tr('ملاحظة')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td>
                    <ItemSelect
                      label={tr('الصنف، السطر {n}', { n: i + 1 })}
                      value={l.itemId}
                      items={items}
                      onChange={(itemId) => set(l.key, { itemId })}
                    />
                  </td>
                  <td>
                    <input
                      className="t-input t-num"
                      dir="ltr"
                      inputMode="decimal"
                      aria-label={tr('الكمية، السطر {n}', { n: i + 1 })}
                      value={l.qty}
                      onChange={(e) => set(l.key, { qty: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      className="t-input"
                      maxLength={500}
                      aria-label={tr('ملاحظة، السطر {n}', { n: i + 1 })}
                      value={l.description}
                      onChange={(e) => set(l.key, { description: e.target.value })}
                    />
                  </td>
                  <td>
                    {lines.length > 1 ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={tr('حذف السطر {n}', { n: i + 1 })}
                        onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                      >
                        {tr('حذف')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="t-panel-f">
          <button type="submit" className="t-btn t-btn-primary" disabled={!valid || busy}>
            {tr('حفظ كمسودة')}
          </button>
          <button type="button" className="t-btn t-btn-ghost" onClick={onCancel}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => setLines((ls) => [...ls, blank()])}
          >
            {tr('إضافة سطر')}
          </button>
        </div>
      </section>
    </form>
  );
}

function RequestView({
  id,
  onBack,
  onEdit,
}: {
  id: string;
  onBack: () => void;
  onEdit: (d: Detail) => void;
}) {
  const { access } = useSession();
  const doc = useLoad(() => api<Detail>(`/v1/purchases/requests/${id}`), id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState<'cancel' | null>(null);
  const [orderDate, setOrderDate] = useState(today());

  const d = doc.data;
  if (!d) return <Pending error={doc.error} retry={doc.reload} />;

  async function run(path: string, body?: object) {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/purchases/requests/${id}/${path}`, { method: 'POST', body });
      doc.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }

  const creates = can(access, 'purchases.requests.create');
  const decides = can(access, 'purchases.requests.approve');
  const buys = can(access, 'purchases.orders.create');
  // An order that was called off leaves the request free again.
  const dropped = d.order?.status === 'cancelled' || d.order?.status === 'rejected';
  const open = d.status === 'approved' || (d.status === 'ordered' && dropped);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{d.number ? tr('طلب شراء {number}', { number: d.number }) : tr('مسودة طلب شراء')}</h1>
          <p className="t-muted">
            {formatDate(d.date)}
            {d.neededDate ? tr(' · مطلوب قبل {date}', { date: formatDate(d.neededDate) }) : ''}
            {d.memo ? ` · ${d.memo}` : ''}
          </p>
        </div>
        <div className="t-row t-push">
          <Badge status={d.status} />
          <button type="button" className="t-btn t-btn-ghost" onClick={onBack}>
            {tr('رجوع')}
          </button>
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            {tr('طباعة طلب عرض سعر')}
          </button>
          {['draft', 'submitted'].includes(d.status) || open ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              disabled={busy}
              onClick={() => setAsking('cancel')}
            >
              {tr('إلغاء الطلب')}
            </button>
          ) : null}
          {d.status === 'draft' && creates ? (
            <>
              <button type="button" className="t-btn t-btn-secondary" onClick={() => onEdit(d)}>
                {tr('تعديل')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy}
                onClick={() => void run('submit')}
              >
                {tr('إرسال للاعتماد')}
              </button>
            </>
          ) : null}
          {d.status === 'submitted' && decides ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => void run('approve')}
            >
              {tr('اعتماد', undefined, 'action')}
            </button>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {d.rejectReason ? (
        <Alert
          tone="warn"
          title={tr('سبب الرفض: {rejectReason}', { rejectReason: d.rejectReason })}
        />
      ) : null}
      {d.order ? (
        <p>
          <Link href={`/purchases/orders?id=${d.order.id}`}>
            {tr('أمر الشراء')} {d.order.number ?? tr('(مسودة)')}
          </Link>
          {dropped ? tr(' (أُلغي، ويمكن إصدار أمر آخر)') : ''}
        </p>
      ) : null}
      {d.status === 'submitted' && decides ? (
        <div className="t-row" style={{ flexWrap: 'wrap', marginBlockEnd: 12 }}>
          <Field
            label={tr('سبب الرفض')}
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
          />
          <button
            type="button"
            className="t-btn t-btn-danger-quiet"
            disabled={busy || reason.trim().length < 3}
            onClick={() => void run('reject', { reason: reason.trim() })}
          >
            {tr('رفض')}
          </button>
        </div>
      ) : null}
      <section className="t-panel">
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('الصنف')}</th>
                <th className="n">{tr('الكمية')}</th>
                <th>{tr('ملاحظة')}</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.id}>
                  <td>
                    {l.sku} {l.itemName}
                  </td>
                  <td className="n t-num">{l.qty}</td>
                  <td>{l.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <QtyPaper
        title="طلب عرض سعر" // i18n-ignore
        number={d.number}
        warning={d.status === 'cancelled' || d.status === 'rejected' ? 'طلب ملغى' : null} // i18n-ignore
        partyLabel="إلى" // i18n-ignore
        party="السادة الموردين" // i18n-ignore
        date={d.date}
        lines={d.lines.map((l, i) => ({
          key: i + 1,
          name: `${l.sku} ${l.itemName}`,
          qty: l.qty,
          note: l.description,
        }))}
        notes={[
          d.neededDate ? `مطلوب التوريد قبل ${formatDate(d.neededDate)}` : null, // i18n-ignore
          'برجاء إرسال أسعاركم ومدة التوريد وصلاحية العرض.', // i18n-ignore
        ]}
      />
      {d.quotes && (d.quotes.length > 0 || open) ? (
        <section className="t-panel">
          <div className="t-panel-h">{tr('عروض الموردين')}</div>
          {d.quotes.length === 0 ? (
            <Empty title={tr('لم يُسجل عرض بعد')} icon="info" />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('المورد')}</th>
                    <th>{tr('تاريخ العرض')}</th>
                    <th>{tr('صالح حتى')}</th>
                    <th className="n">{tr('الإجمالي قبل الضريبة')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.quotes.map((q) => (
                    <tr key={q.id}>
                      <td>{q.supplierName}</td>
                      <td>{formatDate(q.date)}</td>
                      <td>{q.validUntil ? formatDate(q.validUntil) : ''}</td>
                      <td className="n t-num">{money(q.netTotal, access.company.baseCurrency)}</td>
                      <td>
                        {open && buys ? (
                          <button
                            type="button"
                            className="t-btn t-btn-primary t-btn-sm"
                            disabled={busy || !orderDate}
                            aria-label={tr('أمر شراء من {supplierName}', {
                              supplierName: q.supplierName,
                            })}
                            onClick={() => void run('order', { quoteId: q.id, date: orderDate })}
                          >
                            {tr('أمر شراء')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {open && buys && d.quotes.length > 0 ? (
            <div className="t-panel-b">
              <Field
                label={tr('تاريخ أمر الشراء')}
                type="date"
                value={orderDate}
                onChange={(e) => setOrderDate(e.target.value)}
              />
            </div>
          ) : null}
        </section>
      ) : null}
      {open && buys && d.quotes ? <QuoteForm doc={d} onSaved={doc.reload} /> : null}
      {asking ? (
        <ConfirmDialog
          title={tr('إلغاء الطلب')}
          confirm={tr('تأكيد الإلغاء')}
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void run('cancel')}
        >
          {tr('سيُلغى الطلب ولا يمكن فتحه من جديد.')}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function QuoteForm({ doc, onSaved }: { doc: Detail; onSaved: () => void }) {
  const data = useLoad(async () => {
    const [suppliers, taxes] = await Promise.all([
      api<Supplier[]>('/v1/purchases/suppliers?limit=200'),
      api<{ id: string; code: string; nameAr: string; isActive: boolean }[]>(
        '/v1/purchases/tax-codes',
      ),
    ]);
    return { suppliers, taxes };
  });
  const [supplierId, setSupplierId] = useState('');
  const [date, setDate] = useState(today());
  const [validUntil, setValidUntil] = useState('');
  const [taxCodeId, setTaxCodeId] = useState('');
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!data.data) return data.error ? <Alert tone="bad" title={data.error} /> : <Loading />;

  /** Choosing a supplier that already quoted brings their offer back for editing. */
  function choose(id: string) {
    setSupplierId(id);
    const old = doc.quotes?.find((q) => q.supplierId === id);
    setDate(old?.date ?? today());
    setValidUntil(old?.validUntil ?? '');
    setTaxCodeId(old?.prices[0]?.taxCodeId ?? '');
    setPrices(Object.fromEntries(old?.prices.map((p) => [p.requestLineId, p.unitPrice]) ?? []));
  }

  const valid =
    !!supplierId &&
    !!date &&
    !!taxCodeId &&
    doc.lines.every((l) => isPrice(latin(prices[l.id] ?? '')));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/purchases/requests/${doc.id}/quotes`, {
        method: 'PUT',
        body: {
          supplierId,
          date,
          ...(validUntil ? { validUntil } : {}),
          prices: doc.lines.map((l) => ({
            requestLineId: l.id,
            unitPrice: latin(prices[l.id]!),
            taxCodeId,
          })),
        },
      });
      setSupplierId('');
      setPrices({});
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="t-panel" onSubmit={submit} noValidate>
      <div className="t-panel-h">{tr('تسجيل عرض سعر')}</div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <div className="t-panel-b t-row" style={{ flexWrap: 'wrap' }}>
        <SelectField
          label={tr('المورد')}
          value={supplierId}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{tr('اختر موردًا')}</option>
          {data.data.suppliers
            .filter((s) => s.isActive)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.nameAr}
              </option>
            ))}
        </SelectField>
        <Field
          label={tr('تاريخ العرض')}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <Field
          label={tr('صالح حتى (اختياري)')}
          type="date"
          value={validUntil}
          onChange={(e) => setValidUntil(e.target.value)}
        />
        <SelectField
          label={tr('الضريبة')}
          value={taxCodeId}
          onChange={(e) => setTaxCodeId(e.target.value)}
        >
          <option value="">{tr('اختر رمز الضريبة')}</option>
          {data.data.taxes
            .filter((t) => t.isActive)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.code} {t.nameAr}
              </option>
            ))}
        </SelectField>
      </div>
      <div className="t-tablewrap">
        <table className="t-table">
          <thead>
            <tr>
              <th>{tr('الصنف')}</th>
              <th className="n">{tr('الكمية')}</th>
              <th>{tr('سعر الوحدة قبل الضريبة')}</th>
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.itemName}</td>
                <td className="n t-num">{l.qty}</td>
                <td>
                  <input
                    className="t-input t-num"
                    dir="ltr"
                    inputMode="decimal"
                    aria-label={tr('السعر {itemName}', { itemName: l.itemName })}
                    value={prices[l.id] ?? ''}
                    onChange={(e) => setPrices((p) => ({ ...p, [l.id]: e.target.value }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="t-panel-f">
        <button type="submit" className="t-btn t-btn-primary" disabled={!valid || busy}>
          {tr('حفظ العرض')}
        </button>
      </div>
    </form>
  );
}
