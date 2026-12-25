'use client';

import { add, compare, currencyDecimals, isZero, shareOfGross, sub } from '@trova/money';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { QTY, returnShare } from '../../../../../components/sales/amounts';
import {
  fieldGrid,
  latin,
  Messages,
  packHint,
  qtyText,
  useAction,
  useLoad,
  useMoney,
} from '../../../../../components/sales/common';
import {
  itemLabel,
  ITEMS,
  useSearchList,
  type CreditNote,
  type Invoice,
  type Item,
  type ListRow,
} from '../../../../../components/sales/data';
import { foreignMoney, fxNote } from '../../../../../components/sales/fx';
import { Alert, Field, Loading, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { today } from '../../../../../lib/ledger';
import { tr } from '../../../../../lib/i18n';

/** The invoice and how much of each of its lines posted notes already took back. */
async function returnable(invoiceId: string) {
  const [invoice, notes] = await Promise.all([
    api<Invoice>(`/v1/sales/invoices/${invoiceId}`),
    api<ListRow[]>(`/v1/sales/credit-notes?invoiceId=${invoiceId}&limit=200`),
  ]);
  const posted = await Promise.all(
    notes
      .filter((n) => n.status === 'posted')
      .map((n) => api<CreditNote>(`/v1/sales/credit-notes/${n.id}`)),
  );
  const returned = new Map<number, string>();
  for (const l of posted.flatMap((n) => n.lines)) {
    returned.set(l.invoiceLineNo, add(returned.get(l.invoiceLineNo) ?? '0', l.qty));
  }
  return { invoice, returned };
}

function NoteForm({
  editId,
  note,
  invoiceParam,
}: {
  editId: string | null;
  note: CreditNote | null;
  invoiceParam: string;
}) {
  const router = useRouter();
  const { currency, money } = useMoney();
  const items = useSearchList<Item>(ITEMS);
  const [invoiceId, setInvoiceId] = useState(note?.invoiceId ?? invoiceParam);
  const [date, setDate] = useState(note?.date ?? today());
  const [reason, setReason] = useState(note?.reason ?? '');
  const [qtys, setQtys] = useState<Record<number, string>>(
    Object.fromEntries((note?.lines ?? []).map((l) => [l.invoiceLineNo, qtyText(l.qty)])),
  );
  const invoices = useLoad(
    () => api<ListRow[]>('/v1/sales/invoices?status=posted&limit=200'),
    'posted',
  );
  const source = useLoad(async () => (invoiceId ? returnable(invoiceId) : null), invoiceId);
  const { busy, error, run } = useAction();

  const data = source.data?.invoice.id === invoiceId ? source.data : null;
  const foreign = data?.invoice.currency ?? null;
  const share = (amount: string, l: { qty: string }, before: string, qty: string, of: string) =>
    returnShare(amount, l.qty, before, qty, of);
  const rows = (data?.invoice.lines ?? []).map((l) => {
    const before = data!.returned.get(l.lineNo) ?? '0';
    const left = sub(l.qty, before);
    const qty = qtys[l.lineNo] ?? '';
    const given = qty !== '' && !(QTY.test(qty) && isZero(qty));
    const ok = given && QTY.test(qty) && compare(qty, left) <= 0;
    // Priced with the tax inside: what was paid is split first, as credit-note.service.ts does.
    const inside =
      ok && l.grossUnitPrice != null
        ? shareOfGross(l, l.qty, before, qty, currencyDecimals(currency))
        : null;
    return {
      line: l,
      before,
      left,
      qty,
      given,
      ok,
      net: ok ? (inside?.net ?? share(l.net, l, before, qty, currency)) : '0',
      tax: ok ? (inside?.tax ?? share(l.tax, l, before, qty, currency)) : '0',
      fxNet: ok && foreign ? share(l.fxNet!, l, before, qty, foreign) : '0',
      fxTax: ok && foreign ? share(l.fxTax!, l, before, qty, foreign) : '0',
    };
  });
  const chosen = rows.filter((r) => r.given);
  const net = add('0', ...chosen.map((r) => r.net));
  const tax = add('0', ...chosen.map((r) => r.tax));
  const total = add(net, tax);
  const fxNet = add('0', ...chosen.map((r) => r.fxNet));
  const fxTax = add('0', ...chosen.map((r) => r.fxTax));
  const fxTotal = add(fxNet, fxTax);
  const shown = (v: string) => (foreign ? foreignMoney(v, foreign) : money(v));
  const baseNote = data
    ? fxNote({ ...data.invoice, netTotal: net, taxTotal: tax, total }, currency)
    : null;
  const early = data !== null && date < data.invoice.date;
  const valid =
    data !== null &&
    !early &&
    reason.trim() !== '' &&
    chosen.length > 0 &&
    chosen.every((r) => r.ok) &&
    !isZero(total) &&
    (!foreign || !isZero(fxTotal));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const body = {
      invoiceId,
      date,
      reason: reason.trim(),
      lines: chosen.map((r) => ({ invoiceLineNo: r.line.lineNo, qty: r.qty })),
    };
    void run(async () => {
      const r = await api<{ id: string }>(
        editId ? `/v1/sales/credit-notes/${editId}` : '/v1/sales/credit-notes',
        { method: editId ? 'PUT' : 'POST', body },
      );
      router.push(`/sales/credit-notes/${r.id}`);
    });
  }

  return (
    <form onSubmit={submit}>
      <div className="t-ph">
        <h1>{editId ? tr('تعديل مسودة إشعار') : tr('إشعار دائن جديد')}</h1>
      </div>
      <Messages error={error ?? source.error ?? invoices.error} />
      <section className="t-panel">
        <div className="t-panel-b" style={fieldGrid}>
          <SelectField
            label={tr('الفاتورة')}
            value={invoiceId}
            required
            onChange={(e) => {
              setInvoiceId(e.target.value);
              setQtys({});
            }}
          >
            <option value="">{tr('اختر فاتورة مرحّلة')}</option>
            {invoiceId && !invoices.data?.some((i) => i.id === invoiceId) ? (
              <option value={invoiceId}>{data?.invoice.number ?? tr('الفاتورة المحددة')}</option>
            ) : null}
            {invoices.data?.map((i) => (
              <option key={i.id} value={i.id}>
                {i.number} · {formatDate(i.date)} ·{' '}
                {i.currency
                  ? `${foreignMoney(i.fxTotal!, i.currency)} ${i.currency}`
                  : money(i.total)}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('تاريخ الإشعار')}
            type="date"
            value={date}
            required
            error={early ? tr('قبل تاريخ الفاتورة') : null}
            onChange={(e) => setDate(e.target.value)}
          />
          <Field
            label={tr('سبب الإشعار')}
            value={reason}
            maxLength={500}
            required
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        {!invoiceId ? (
          <Alert tone="info" title={tr('اختر الفاتورة لعرض سطورها.')} />
        ) : !data ? (
          source.error ? null : (
            <Loading />
          )
        ) : (
          <>
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الصنف')}</th>
                    <th className="n">{tr('المباع')}</th>
                    <th className="n">{tr('المرتجع سابقًا')}</th>
                    <th style={{ minWidth: 110 }}>{tr('كمية المرتجع')}</th>
                    <th className="n">{tr('الصافي')}</th>
                    <th className="n">{tr('الضريبة')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.line.lineNo}>
                      <td className="c-wide">
                        {r.line.description ?? itemLabel(items.byId.get(r.line.itemId))}
                        {packHint(r.line.pack, items.byId.get(r.line.itemId))}
                      </td>
                      <td data-label={tr('المباع')} className="n t-num">
                        {qtyText(r.line.qty)}
                      </td>
                      <td data-label={tr('المرتجع سابقًا')} className="n t-num">
                        {qtyText(r.before)}
                      </td>
                      <td data-label={tr('كمية المرتجع')}>
                        <input
                          className="t-input t-num"
                          dir="ltr"
                          inputMode="decimal"
                          aria-label={tr('كمية المرتجع، السطر {lineNo}', { lineNo: r.line.lineNo })}
                          aria-invalid={r.given && !r.ok ? true : undefined}
                          disabled={isZero(r.left)}
                          value={r.qty}
                          onChange={(e) =>
                            setQtys((q) => ({ ...q, [r.line.lineNo]: latin(e.target.value) }))
                          }
                        />
                        {r.given && !r.ok ? (
                          <span className="t-error">
                            {tr('المتاح')} {qtyText(r.left)}
                          </span>
                        ) : null}
                      </td>
                      <td data-label={tr('الصافي')} className="n t-num">
                        {r.ok ? shown(foreign ? r.fxNet : r.net) : ''}
                      </td>
                      <td data-label={tr('الضريبة')} className="n t-num">
                        {r.ok ? shown(foreign ? r.fxTax : r.tax) : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="t-panel-b t-row">
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                onClick={() =>
                  setQtys(
                    Object.fromEntries(
                      rows
                        .filter((r) => !isZero(r.left))
                        .map((r) => [r.line.lineNo, qtyText(r.left)]),
                    ),
                  )
                }
              >
                {tr('إرجاع كل المتبقي')}
              </button>
              <span className="t-push t-num" role="status" aria-label={tr('الإجماليات')}>
                {tr('الصافي')} {shown(foreign ? fxNet : net)} {tr('· الضريبة')}{' '}
                {shown(foreign ? fxTax : tax)} ·{' '}
                <b>
                  {tr('الإجمالي')} {shown(foreign ? fxTotal : total)} {foreign ?? currency}
                </b>
              </span>
            </div>
            {baseNote ? <p className="t-panel-b t-muted">{baseNote}</p> : null}
          </>
        )}
        <div className="t-panel-f">
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            {tr('حفظ كمسودة')}
          </button>
          <Link
            href={editId ? `/sales/credit-notes/${editId}` : '/sales/credit-notes'}
            className="t-btn t-btn-ghost"
          >
            {tr('إلغاء')}
          </Link>
        </div>
      </section>
    </form>
  );
}

function Editor() {
  const params = useSearchParams();
  const edit = params.get('edit');
  const invoice = params.get('invoice') ?? '';
  const note = useLoad(
    async () => (edit ? api<CreditNote>(`/v1/sales/credit-notes/${edit}`) : null),
    edit ?? '',
  );
  if (edit && !note.data) {
    return note.error ? <Alert tone="bad" title={note.error} /> : <Loading />;
  }
  return <NoteForm key={edit ?? invoice} editId={edit} note={note.data} invoiceParam={invoice} />;
}

export default function NewCreditNotePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Editor />
    </Suspense>
  );
}
