'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { add, compare, isZero, sub } from '@trova/money';
import {
  ConfirmDialog,
  DialogButtons,
  Pending,
  StatusBadge,
  errorText,
  grid,
  isQty,
  money,
  useLoad,
} from '../../../../components/purchases/common';
import { latin, packHint, Segments } from '../../../../components/sales/common';
import {
  NOTHING_NOTED,
  notedByLine,
  reducedValue,
  returnedValue,
  valueLeft,
} from '../../../../components/sales/price-note';
import { share } from '../../../../components/purchases/return-preview';
import type {
  Invoice,
  InvoiceRow,
  Item,
  PostResult,
  ReturnDoc,
  ReturnRow,
  Supplier,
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

type Editing = { draft: ReturnDoc | null; invoiceId: string };

function Returns() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const params = useSearchParams();
  const fromInvoice = params.get('invoice');
  const create = can(access, 'purchases.invoices.create');
  const [editing, setEditing] = useState<Editing | null>(
    fromInvoice && create ? { draft: null, invoiceId: fromInvoice } : null,
  );
  const [showing, setShowing] = useState<string | null>(params.get('id'));
  const [notice, setNotice] = useState<string | null>(null);
  const search = useDocSearch();
  const fetchRows = (offset = 0) =>
    api<ReturnRow[]>(
      search.url(`/v1/purchases/returns?limit=200${offset ? `&offset=${offset}` : ''}`),
    );
  const list = useLoad(() => fetchRows(), search.key);
  const older = useMore(list.data, fetchRows);
  const suppliers = useLoad(() =>
    api<Supplier[]>('/v1/purchases/suppliers?limit=200').catch(() => [] as Supplier[]),
  );
  const names = new Map(suppliers.data?.map((s) => [s.id, s.nameAr]));

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('مرتجعات الشراء')}</h1>
          <p className="t-muted">
            {older.rows
              ? tr(
                  '{n}{value} مرتجعًا',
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
                setEditing({ draft: null, invoiceId: '' });
              }}
            >
              {tr('مرتجع جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        <DocSearch search={search} />
        {!older.rows ? (
          list.error ? (
            <Pending error={list.error} retry={list.reload} />
          ) : (
            <Loading />
          )
        ) : older.rows.length === 0 ? (
          <Empty title={tr('لا توجد مرتجعات')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('المورد')}</th>
                  <th className="n">{tr('الإجمالي')}</th>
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
                        onClick={() => {
                          setNotice(null);
                          setShowing(r.id);
                        }}
                      >
                        <span className="t-num">{r.number ?? tr('مسودة')}</span>
                      </button>
                      {r.priceOnly ? <span className="t-sub">{tr('تخفيض سعر')}</span> : null}
                    </td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>{names.get(r.supplierId) ?? ''}</td>
                    <td className="n t-num">
                      {money(r.total, currency)}
                      {r.currency ? (
                        <span className="t-sub">
                          {money(r.fxTotal!, r.currency)} {r.currency}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <StatusBadge status={r.status} />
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
        <ReturnEditor
          {...editing}
          onClose={() => setEditing(null)}
          onSaved={(id, priceOnly) => {
            setEditing(null);
            setNotice(
              priceOnly
                ? tr('حُفظت مسودة تخفيض السعر. رحّلها لإثبات القيد.')
                : tr('حُفظت مسودة المرتجع. رحّلها لإخراج المخزون وإثبات القيد.'),
            );
            setShowing(id);
            list.reload();
          }}
        />
      ) : null}
      {showing ? (
        <ReturnView
          id={showing}
          onClose={() => setShowing(null)}
          onChanged={list.reload}
          onEdit={(draft) => {
            setShowing(null);
            setNotice(null);
            setEditing({ draft, invoiceId: draft.invoiceId });
          }}
        />
      ) : null}
    </>
  );
}

function ReturnEditor({
  draft,
  invoiceId: initial,
  onClose,
  onSaved,
}: Editing & { onClose: () => void; onSaved: (id: string, priceOnly: boolean) => void }) {
  const currency = useSession().access.company.baseCurrency;
  const [invoiceId, setInvoiceId] = useState(initial);
  const [date, setDate] = useState(draft?.date ?? today());
  const [reason, setReason] = useState(draft?.reason ?? '');
  const [chosenKind, setKind] = useState<'goods' | 'price'>(draft?.priceOnly ? 'price' : 'goods');
  const [qtys, setQtys] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      (draft?.priceOnly ? [] : (draft?.lines ?? [])).map((l) => [l.invoiceLineNo, l.qty]),
    ),
  );
  const [amounts, setAmounts] = useState<Record<number, string>>(() =>
    Object.fromEntries((draft?.priceOnly ? draft.lines : []).map((l) => [l.invoiceLineNo, l.net])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lookups = useLoad(async () => {
    const [invoices, items] = await Promise.all([
      api<InvoiceRow[]>('/v1/purchases/invoices?status=posted&limit=200'),
      api<Item[]>('/v1/inventory/items?limit=200').catch(() => [] as Item[]),
    ]);
    return {
      invoices,
      items: new Map(items.map((i) => [i.id, `${i.sku} ${i.nameAr}`])),
      units: new Map(items.map((i) => [i.id, i])),
    };
  });
  // The invoice, and what earlier posted returns already took off each line.
  const source = useLoad(async () => {
    if (!invoiceId) return null;
    const [invoice, rows] = await Promise.all([
      api<Invoice>(`/v1/purchases/invoices/${invoiceId}`),
      api<ReturnRow[]>(`/v1/purchases/returns?invoiceId=${invoiceId}&limit=200`),
    ]);
    const posted = await Promise.all(
      rows
        .filter((r) => r.status === 'posted')
        .map((r) => api<ReturnDoc>(`/v1/purchases/returns/${r.id}`)),
    );
    return { invoice, noted: notedByLine(posted.flatMap((r) => r.lines)) };
  }, invoiceId);

  const src = source.data?.invoice.id === invoiceId ? source.data : null;
  const fx = src?.invoice.currency ?? null;
  // A foreign invoice sends goods back only.
  const priceOnly = chosenKind === 'price' && !fx;
  const rows = (src?.invoice.lines ?? []).map((l) => {
    const noted = src!.noted.get(l.lineNo) ?? NOTHING_NOTED;
    const before = noted.qty;
    const remaining = sub(l.qty, before);
    const value = valueLeft(l, noted, false);
    const qty = (qtys[l.lineNo] ?? '').trim();
    const amount = (amounts[l.lineNo] ?? '').trim();
    const lowered = priceOnly && amount ? reducedValue(l, noted, amount, currency, false) : null;
    const ok = priceOnly
      ? lowered !== null
      : isQty(qty) && compare(qty, '0') > 0 && compare(qty, remaining) <= 0;
    const taken = ok && !priceOnly ? returnedValue(l, noted, qty, currency, false) : lowered;
    const back = ok && !priceOnly && fx;
    return {
      line: l,
      remaining,
      value,
      qty,
      amount,
      entered: priceOnly ? amount : qty,
      ok,
      net: taken?.net ?? '0',
      tax: taken?.tax ?? '0',
      fxNet: back ? share(l.fxNet!, l.qty, before, qty, fx) : '0',
      fxTax: back ? share(l.fxTax!, l.qty, before, qty, fx) : '0',
    };
  });
  const chosen = rows.filter((r) => r.entered);
  const netTotal = add('0', ...chosen.map((r) => r.net));
  const taxTotal = add('0', ...chosen.map((r) => r.tax));
  const total = add(netTotal, taxTotal);
  const fxNetTotal = add('0', ...chosen.map((r) => r.fxNet));
  const fxTaxTotal = add('0', ...chosen.map((r) => r.fxTax));
  const valid =
    !!src &&
    !!date &&
    !!reason.trim() &&
    chosen.length > 0 &&
    chosen.every((r) => r.ok) &&
    compare(total, '0') > 0;

  async function save() {
    setBusy(true);
    setError(null);
    const body = {
      invoiceId,
      date,
      reason: reason.trim(),
      lines: chosen.map((r) => ({
        invoiceLineNo: r.line.lineNo,
        ...(priceOnly ? { amount: r.amount } : { qty: r.qty }),
      })),
    };
    try {
      if (draft) {
        await api(`/v1/purchases/returns/${draft.id}`, { method: 'PUT', body });
        onSaved(draft.id, priceOnly);
      } else {
        const r = await api<{ id: string }>('/v1/purchases/returns', { method: 'POST', body });
        onSaved(r.id, priceOnly);
      }
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={draft ? tr('تعديل مرتجع') : tr('مرتجع شراء جديد')}
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} onSave={save} disabled={busy || !valid} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!lookups.data ? (
        <Pending error={lookups.error} retry={lookups.reload} />
      ) : (
        <>
          {fx ? null : (
            <Segments
              label={tr('نوع المرتجع')}
              value={chosenKind}
              options={[
                ['goods', tr('إرجاع بضاعة')],
                ['price', tr('تخفيض السعر بدون إرجاع بضاعة')],
              ]}
              onChange={setKind}
            />
          )}
          <div style={grid}>
            <SelectField
              label={tr('الفاتورة المرحّلة')}
              value={invoiceId}
              disabled={!!draft}
              onChange={(e) => {
                setInvoiceId(e.target.value);
                setQtys({});
                setAmounts({});
              }}
            >
              <option value="">{tr('اختر الفاتورة')}</option>
              {lookups.data.invoices.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.number} · {i.supplierRef}
                  {i.currency ? ` · ${i.currency}` : ''}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('تاريخ المرتجع')}
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <Field
              label={tr('سبب الإرجاع')}
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          {!invoiceId ? null : !src ? (
            <Pending error={source.error} retry={source.reload} />
          ) : (
            <>
              <div className="t-tablewrap">
                <table className="t-table t-cardlist">
                  <thead>
                    <tr>
                      <th>{tr('الصنف')}</th>
                      {priceOnly ? (
                        <>
                          <th className="n">{tr('المتبقي من قيمة السطر')}</th>
                          <th style={{ minWidth: 130 }}>{tr('قيمة التخفيض')}</th>
                        </>
                      ) : (
                        <>
                          <th className="n">{tr('المشترى')}</th>
                          <th className="n">{tr('المتبقي')}</th>
                          <th style={{ minWidth: 100 }}>{tr('المرتجع')}</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.line.lineNo}>
                        <td className="c-wide">
                          {lookups.data!.items.get(r.line.itemId) ?? r.line.itemId}
                          {packHint(r.line.pack, lookups.data!.units.get(r.line.itemId))}
                        </td>
                        {priceOnly ? (
                          <>
                            <td data-label={tr('المتبقي من قيمة السطر')} className="n t-num">
                              {money(r.value, currency)}
                            </td>
                            <td data-label={tr('قيمة التخفيض')}>
                              <input
                                className="t-input t-num"
                                inputMode="decimal"
                                dir="ltr"
                                aria-label={tr('قيمة التخفيض، السطر {lineNo}', {
                                  lineNo: r.line.lineNo,
                                })}
                                aria-invalid={r.amount && !r.ok ? true : undefined}
                                disabled={isZero(r.value)}
                                value={amounts[r.line.lineNo] ?? ''}
                                onChange={(e) =>
                                  setAmounts((a) => ({
                                    ...a,
                                    [r.line.lineNo]: latin(e.target.value),
                                  }))
                                }
                              />
                              <span className="t-sub">{tr('قبل الضريبة')}</span>
                              {r.amount && !r.ok ? (
                                <span className="t-error">
                                  {tr('المتاح')} {money(r.value, currency)}
                                </span>
                              ) : null}
                            </td>
                          </>
                        ) : (
                          <>
                            <td data-label={tr('المشترى')} className="n t-num">
                              {r.line.qty}
                            </td>
                            <td data-label={tr('المتبقي')} className="n t-num">
                              {r.remaining}
                            </td>
                            <td data-label={tr('المرتجع')}>
                              <input
                                className="t-input t-num"
                                inputMode="decimal"
                                dir="ltr"
                                aria-label={tr('الكمية المرتجعة، السطر {lineNo}', {
                                  lineNo: r.line.lineNo,
                                })}
                                aria-invalid={r.qty && !r.ok ? true : undefined}
                                disabled={compare(r.remaining, '0') <= 0}
                                value={qtys[r.line.lineNo] ?? ''}
                                onChange={(e) =>
                                  setQtys((q) => ({ ...q, [r.line.lineNo]: e.target.value }))
                                }
                              />
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {fx ? (
                <>
                  <p role="status">
                    {tr('الصافي')} {money(fxNetTotal, fx)} {tr('· الضريبة')} {money(fxTaxTotal, fx)}{' '}
                    {tr('· الإجمالي')}{' '}
                    <b className="t-num">{money(add(fxNetTotal, fxTaxTotal), fx)}</b> {fx}
                  </p>
                  <p className="t-muted">
                    {tr('بعملة الشركة بسعر الفاتورة ({rate}): {amount} {currency}', {
                      rate: src.invoice.fxRate ?? '',
                      amount: money(total, currency),
                      currency,
                    })}
                  </p>
                </>
              ) : (
                <p role="status">
                  {tr('الصافي')} {money(netTotal, currency)} {tr('· الضريبة')}{' '}
                  {money(taxTotal, currency)} {tr('· الإجمالي')}{' '}
                  <b className="t-num">{money(total, currency)}</b>
                </p>
              )}
            </>
          )}
        </>
      )}
    </Dialog>
  );
}

function ReturnView({
  id,
  onClose,
  onChanged,
  onEdit,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
  onEdit: (draft: ReturnDoc) => void;
}) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const doc = useLoad(() => api<ReturnDoc>(`/v1/purchases/returns/${id}`), id);
  const [asking, setAsking] = useState<'post' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const d = doc.data;
  const fx = d?.currency ?? null;
  const written = fx ?? currency;

  async function run(action: 'post' | 'delete') {
    setBusy(true);
    setError(null);
    try {
      if (action === 'delete') {
        await api(`/v1/purchases/returns/${id}`, { method: 'DELETE' });
        onChanged();
        onClose();
        return;
      }
      const r = await api<PostResult>(`/v1/purchases/returns/${id}/post`, { method: 'POST' });
      setDone(
        r.status === 'posted'
          ? tr('رُحّل المرتجع برقم {number}.', { number: r.number })
          : tr('أُرسل المرتجع للموافقة. يُرحَّل بعد اعتماده.'),
      );
      doc.reload();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
    setAsking(null);
  }

  if (asking) {
    return (
      <ConfirmDialog
        title={asking === 'post' ? tr('ترحيل المرتجع') : tr('حذف المسودة')}
        confirm={asking === 'post' ? tr('تأكيد الترحيل') : tr('تأكيد الحذف')}
        danger={asking === 'delete'}
        busy={busy}
        onClose={() => setAsking(null)}
        onConfirm={() => void run(asking)}
      >
        {asking === 'post'
          ? d?.priceOnly
            ? tr('الترحيل يخفّض المستحق للمورد ويثبت القيد دون إخراج بضاعة، ولا يمكن تعديله بعده.')
            : tr('الترحيل يخرج المخزون ويثبت القيد، ولا يمكن تعديل المرتجع بعده.')
          : tr('تُحذف المسودة نهائيًا.')}
      </ConfirmDialog>
    );
  }

  return (
    <Dialog
      wide
      title={d?.number ? tr('مرتجع {number}', { number: d.number }) : tr('مرتجع شراء')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          {d?.status === 'draft' && can(access, 'purchases.invoices.create') ? (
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
          {d?.status === 'draft' && can(access, 'purchases.invoices.post') ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAsking('post')}>
              {tr('ترحيل', undefined, 'post')}
            </button>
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
            <StatusBadge status={d.status} /> {formatDate(d.date)} · {d.reason}
          </p>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('سطر الفاتورة')}</th>
                  <th className="n">{tr('الكمية')}</th>
                  <th className="n">{tr('الصافي')}</th>
                  <th className="n">{tr('الضريبة')}</th>
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l) => (
                  <tr key={l.lineNo}>
                    <td className="t-num">{l.invoiceLineNo}</td>
                    <td className="n t-num">{isZero(l.qty) ? tr('تخفيض سعر') : l.qty}</td>
                    <td className="n t-num">{money(fx ? l.fxNet! : l.net, written)}</td>
                    <td className="n t-num">{money(fx ? l.fxTax! : l.tax, written)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {tr('الإجمالي')} <b className="t-num">{money(fx ? d.fxTotal! : d.total, written)}</b>
            {fx ? ` ${fx}` : ''}
          </p>
          {fx ? (
            <p className="t-muted">
              {tr('بسعر الفاتورة 1 {fx} = {rate} {currency}: {amount} {currency}', {
                fx,
                rate: d.fxRate ?? '',
                currency,
                amount: money(d.total, currency),
              })}
            </p>
          ) : null}
        </>
      )}
    </Dialog>
  );
}

export default function PurchaseReturnsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Returns />
    </Suspense>
  );
}
