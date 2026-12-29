'use client';

import { add, compare, isZero, sub } from '@trova/money';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { QTY, returnShare } from '../../../../../components/sales/amounts';
import {
  NOTHING_NOTED,
  notedByLine,
  reducedValue,
  returnedValue,
  valueLeft,
} from '../../../../../components/sales/price-note';
import {
  fieldGrid,
  latin,
  Messages,
  packHint,
  qtyText,
  Segments,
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

/** The invoice and what posted notes already took off each of its lines. */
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
  return { invoice, noted: notedByLine(posted.flatMap((n) => n.lines)) };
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
  const [chosenKind, setKind] = useState<'goods' | 'price'>(note?.priceOnly ? 'price' : 'goods');
  const [qtys, setQtys] = useState<Record<number, string>>(
    Object.fromEntries(
      (note?.priceOnly ? [] : (note?.lines ?? [])).map((l) => [l.invoiceLineNo, qtyText(l.qty)]),
    ),
  );
  // Amounts typed here; a line not typed in shows what the draft saved.
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const invoices = useLoad(
    () => api<ListRow[]>('/v1/sales/invoices?status=posted&limit=200'),
    'posted',
  );
  const source = useLoad(async () => (invoiceId ? returnable(invoiceId) : null), invoiceId);
  const { busy, error, run } = useAction();

  const data = source.data?.invoice.id === invoiceId ? source.data : null;
  const foreign = data?.invoice.currency ?? null;
  // A foreign invoice takes goods back only.
  const priceOnly = chosenKind === 'price' && !foreign;
  const share = (amount: string, l: { qty: string }, before: string, qty: string, of: string) =>
    returnShare(amount, l.qty, before, qty, of);
  const rows = (data?.invoice.lines ?? []).map((l) => {
    const noted = data!.noted.get(l.lineNo) ?? NOTHING_NOTED;
    const before = noted.qty;
    const left = sub(l.qty, before);
    const inclusive = l.grossUnitPrice != null;
    const value = valueLeft(l, noted, inclusive);
    const saved =
      note?.priceOnly && note.invoiceId === invoiceId
        ? note.lines.find((x) => x.invoiceLineNo === l.lineNo)
        : undefined;
    const amount =
      amounts[l.lineNo] ?? (saved ? (inclusive ? add(saved.net, saved.tax) : saved.net) : '');
    const qty = qtys[l.lineNo] ?? '';
    const entered = priceOnly ? amount : qty;
    const given = entered !== '' && !(QTY.test(entered) && isZero(entered));
    const lowered = given && priceOnly ? reducedValue(l, noted, amount, currency, inclusive) : null;
    const ok = given && (priceOnly ? lowered !== null : QTY.test(qty) && compare(qty, left) <= 0);
    const taken =
      ok && !priceOnly ? returnedValue(l, noted, qty, currency, inclusive) : (lowered ?? null);
    const back = ok && !priceOnly && foreign;
    return {
      line: l,
      before,
      left,
      value,
      inclusive,
      amount,
      qty,
      given,
      ok,
      net: taken?.net ?? '0',
      tax: taken?.tax ?? '0',
      fxNet: back ? share(l.fxNet!, l, before, qty, foreign) : '0',
      fxTax: back ? share(l.fxTax!, l, before, qty, foreign) : '0',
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
      lines: chosen.map((r) => ({
        invoiceLineNo: r.line.lineNo,
        ...(priceOnly ? { amount: r.amount } : { qty: r.qty }),
      })),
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
        {foreign ? null : (
          <div className="t-panel-b">
            <Segments
              label={tr('نوع الإشعار')}
              value={chosenKind}
              options={[
                ['goods', tr('إرجاع بضاعة')],
                ['price', tr('تخفيض السعر بدون إرجاع بضاعة')],
              ]}
              onChange={setKind}
            />
          </div>
        )}
        <div className="t-panel-b" style={fieldGrid}>
          <SelectField
            label={tr('الفاتورة')}
            value={invoiceId}
            required
            onChange={(e) => {
              setInvoiceId(e.target.value);
              setQtys({});
              setAmounts({});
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
                    {priceOnly ? (
                      <>
                        <th className="n">{tr('المتبقي من قيمة السطر')}</th>
                        <th style={{ minWidth: 130 }}>{tr('قيمة التخفيض')}</th>
                      </>
                    ) : (
                      <>
                        <th className="n">{tr('المباع')}</th>
                        <th className="n">{tr('المرتجع سابقًا')}</th>
                        <th style={{ minWidth: 110 }}>{tr('كمية المرتجع')}</th>
                      </>
                    )}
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
                      {priceOnly ? (
                        <>
                          <td data-label={tr('المتبقي من قيمة السطر')} className="n t-num">
                            {money(r.value)}
                          </td>
                          <td data-label={tr('قيمة التخفيض')}>
                            <input
                              className="t-input t-num"
                              dir="ltr"
                              inputMode="decimal"
                              aria-label={tr('قيمة التخفيض، السطر {lineNo}', {
                                lineNo: r.line.lineNo,
                              })}
                              aria-invalid={r.given && !r.ok ? true : undefined}
                              disabled={isZero(r.value)}
                              value={r.amount}
                              onChange={(e) =>
                                setAmounts((a) => ({
                                  ...a,
                                  [r.line.lineNo]: latin(e.target.value),
                                }))
                              }
                            />
                            <span className="t-sub">
                              {r.inclusive ? tr('شامل الضريبة') : tr('قبل الضريبة')}
                            </span>
                            {r.given && !r.ok ? (
                              <span className="t-error">
                                {tr('المتاح')} {money(r.value)}
                              </span>
                            ) : null}
                          </td>
                        </>
                      ) : (
                        <>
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
                              aria-label={tr('كمية المرتجع، السطر {lineNo}', {
                                lineNo: r.line.lineNo,
                              })}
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
                        </>
                      )}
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
              {priceOnly ? null : (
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
              )}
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
