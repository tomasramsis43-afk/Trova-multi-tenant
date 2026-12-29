'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { compare, isZero } from '@trova/money';
import {
  ConfirmDialog,
  Messages,
  packHint,
  qtyText,
  StatusBadge,
  useAction,
  useLoad,
  useMoney,
} from '../../../../../components/sales/common';
import {
  CUSTOMERS,
  customerLabel,
  itemLabel,
  ITEMS,
  useSearchList,
  type CreditNote,
  type Customer,
  type Invoice,
  type Item,
} from '../../../../../components/sales/data';
import { foreignMoney, fxNote, fxNoteAr } from '../../../../../components/sales/fx';
import { A4Document } from '../../../../../components/print/a4-document';
import { printed } from '../../../../../components/e-invoicing/data';
import { EInvoicePanel } from '../../../../../components/e-invoicing/panel';
import { Alert, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';
import { tr, trx } from '../../../../../lib/i18n';

export default function CreditNotePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const { money, currency } = useMoney();
  const customers = useSearchList<Customer>(CUSTOMERS);
  const items = useSearchList<Item>(ITEMS);
  const state = useLoad(async () => {
    const note = await api<CreditNote>(`/v1/sales/credit-notes/${id}`);
    const invoice = await api<Invoice>(`/v1/sales/invoices/${note.invoiceId}`);
    // Paid for already: what was returned is now owed back to the customer.
    const credit =
      note.status === 'posted' && can(access, 'sales.receipts.reverse')
        ? await api<{ available: string | null }>(
            `/v1/sales/receipts/credit?customerId=${note.customerId}`,
          ).then(
            (r) => r.available,
            () => null,
          )
        : null;
    return { note, invoice, credit };
  }, id);
  const [asking, setAsking] = useState<'post' | 'delete' | null>(null);
  const { busy, error, notice, run } = useAction();

  async function post() {
    await run(async () => {
      const r = await api<{ status: 'posted' | 'pending_approval'; number?: string }>(
        `/v1/sales/credit-notes/${id}/post`,
        { method: 'POST' },
      );
      return r.status === 'posted'
        ? tr('رُحّل الإشعار برقم {number}.', { number: r.number ?? '' })
        : tr('أُرسل الإشعار للموافقة. يُرحَّل بعد اعتماده.');
    });
    setAsking(null);
    state.reload();
  }

  async function remove() {
    const ok = await run(async () => {
      await api(`/v1/sales/credit-notes/${id}`, { method: 'DELETE' });
    });
    setAsking(null);
    if (ok) router.replace('/sales/credit-notes');
  }

  if (!state.data) return state.error ? <Alert tone="bad" title={state.error} /> : <Loading />;
  const { note, invoice, credit } = state.data;
  const draft = note.status === 'draft';
  const paper = printed(note.eInvoice, 'credit-note', 'إشعار دائن'); // i18n-ignore
  const foreign = note.currency ?? null;
  const rate = fxNote(note, currency);
  const paperRate = fxNoteAr(note, currency);
  // In the currency of the invoice it takes back from.
  const lines = foreign
    ? note.lines.map((l) => ({ ...l, net: l.fxNet!, tax: l.fxTax! }))
    : note.lines;
  const totals = foreign
    ? { netTotal: note.fxNetTotal!, taxTotal: note.fxTaxTotal!, total: note.fxTotal! }
    : note;
  const shown = (v: string) => (foreign ? foreignMoney(v, foreign) : money(v));

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            {note.number
              ? tr('إشعار دائن {number}', { number: note.number })
              : tr('مسودة إشعار دائن')}
          </h1>
          <p className="t-muted">
            {access.company.legalName} · {customerLabel(customers.byId.get(note.customerId))} ·{' '}
            {formatDate(note.date)}
          </p>
        </div>
        <div className="t-row t-push">
          {note.priceOnly ? <span className="t-badge">{tr('تخفيض سعر')}</span> : null}
          <StatusBadge status={note.status} />
          {credit && compare(credit, '0') > 0 ? (
            <Link
              className="t-btn t-btn-primary"
              href={`/accounting/cheques?refund=${note.customerId}`}
            >
              {tr('رد المبلغ للعميل')}
            </Link>
          ) : null}
          {draft && can(access, 'sales.invoices.create') ? (
            <>
              <Link className="t-btn t-btn-secondary" href={`/sales/credit-notes/new?edit=${id}`}>
                {tr('تعديل')}
              </Link>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                disabled={busy}
                onClick={() => setAsking('delete')}
              >
                {tr('حذف')}
              </button>
            </>
          ) : null}
          {draft && can(access, 'sales.invoices.post') ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => setAsking('post')}
            >
              {tr('ترحيل', undefined, 'post')}
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            {tr('طباعة', undefined, 'action')}
          </button>
        </div>
      </div>
      <Messages error={error ?? state.error} notice={notice} />
      {note.status === 'pending_approval' ? (
        <Alert tone="warn" title={tr('الإشعار بانتظار الموافقة')}>
          {tr('القرار من')} <Link href="/approvals">{tr('صندوق الموافقات')}</Link>.
        </Alert>
      ) : null}
      {rate ? <Alert tone="info" title={rate} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          {trx('على {invoice} — السبب: {reason}', {
            invoice: (
              <Link href={`/sales/invoices/${invoice.id}`}>
                {tr('الفاتورة {number}', { number: invoice.number ?? '' })}
              </Link>
            ),
            reason: note.reason,
          })}
        </div>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('الصنف')}</th>
                <th className="n">{tr('الكمية')}</th>
                <th className="n">{tr('الصافي')}</th>
                <th className="n">{tr('الضريبة')}</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const sold = invoice.lines.find((x) => x.lineNo === l.invoiceLineNo);
                return (
                  <tr key={l.lineNo}>
                    <td>
                      {sold?.description ?? itemLabel(items.byId.get(sold?.itemId ?? ''))}
                      {packHint(sold?.pack, items.byId.get(sold?.itemId ?? ''))}
                    </td>
                    <td className="n t-num">{isZero(l.qty) ? tr('تخفيض سعر') : qtyText(l.qty)}</td>
                    <td className="n t-num">{shown(l.net)}</td>
                    <td className="n t-num">{shown(l.tax)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2}>
                  <b>
                    {tr('الإجمالي')} {shown(totals.total)} {foreign ?? currency}
                  </b>
                </td>
                <td className="n t-num">{shown(totals.netTotal)}</td>
                <td className="n t-num">{shown(totals.taxTotal)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
      <EInvoicePanel eInvoice={note.eInvoice} onChanged={state.reload} />
      <A4Document
        title={paper.title}
        qr={paper.qr}
        number={note.number ?? null}
        warning={note.status === 'posted' ? paper.warning : 'مستند غير مرحّل — ليس إشعارًا دائنًا'} // i18n-ignore
        dates={[['التاريخ', note.date]]} // i18n-ignore
        customer={customers.byId.get(note.customerId) ?? null}
        lines={lines.map((l) => {
          const sold = invoice.lines.find((x) => x.lineNo === l.invoiceLineNo);
          return {
            key: l.lineNo,
            name: sold?.description ?? itemLabel(items.byId.get(sold?.itemId ?? '')),
            qty: l.qty,
            ...(isZero(l.qty) ? { qtyLabel: 'تخفيض سعر' } : {}), // i18n-ignore
            unitPrice: null,
            discount: null,
            net: l.net,
            tax: l.tax,
            taxRate: sold?.taxRate ?? null,
          };
        })}
        totals={totals}
        currency={foreign ?? undefined}
        notes={[
          `على الفاتورة ${invoice.number ?? ''} — السبب: ${note.reason}`, // i18n-ignore
          paperRate,
        ]}
      />
      {asking === 'post' ? (
        <ConfirmDialog
          title={tr('ترحيل الإشعار')}
          confirm={tr('تأكيد الترحيل')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void post()}
        >
          {tr(
            note.priceOnly
              ? 'سيُخفَّض رصيد العميل بمبلغ {amount} {currency} دون إرجاع بضاعة. لا يمكن التراجع بعد الترحيل.'
              : 'سيُخفَّض رصيد العميل بمبلغ {amount} {currency} وتعود البضاعة للمخزون. لا يمكن التراجع بعد الترحيل.',
            { amount: shown(totals.total), currency: foreign ?? currency },
          )}
        </ConfirmDialog>
      ) : null}
      {asking === 'delete' ? (
        <ConfirmDialog
          title={tr('حذف المسودة')}
          confirm={tr('حذف نهائيًا')}
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void remove()}
        >
          {tr('ستُحذف هذه المسودة ولا يمكن استرجاعها.')}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
