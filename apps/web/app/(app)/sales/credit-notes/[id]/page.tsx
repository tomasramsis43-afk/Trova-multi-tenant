'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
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
import { A4Document } from '../../../../../components/print/a4-document';
import { printed } from '../../../../../components/e-invoicing/data';
import { EInvoicePanel } from '../../../../../components/e-invoicing/panel';
import { Alert, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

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
    return { note, invoice };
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
        ? `رُحّل الإشعار برقم ${r.number}.`
        : 'أُرسل الإشعار للموافقة. يُرحَّل بعد اعتماده.';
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
  const { note, invoice } = state.data;
  const draft = note.status === 'draft';
  const paper = printed(note.eInvoice, 'credit-note', 'إشعار دائن');

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{note.number ? `إشعار دائن ${note.number}` : 'مسودة إشعار دائن'}</h1>
          <p className="t-muted">
            {access.company.legalName} · {customerLabel(customers.byId.get(note.customerId))} ·{' '}
            {formatDate(note.date)}
          </p>
        </div>
        <div className="t-row t-push">
          <StatusBadge status={note.status} />
          {draft && can(access, 'sales.invoices.create') ? (
            <>
              <Link className="t-btn t-btn-secondary" href={`/sales/credit-notes/new?edit=${id}`}>
                تعديل
              </Link>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                disabled={busy}
                onClick={() => setAsking('delete')}
              >
                حذف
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
              ترحيل
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            طباعة
          </button>
        </div>
      </div>
      <Messages error={error ?? state.error} notice={notice} />
      {note.status === 'pending_approval' ? (
        <Alert tone="warn" title="الإشعار بانتظار الموافقة">
          القرار من <Link href="/approvals">صندوق الموافقات</Link>.
        </Alert>
      ) : null}
      <section className="t-panel">
        <div className="t-panel-h">
          على <Link href={`/sales/invoices/${invoice.id}`}>الفاتورة {invoice.number}</Link> — السبب:{' '}
          {note.reason}
        </div>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>الصنف</th>
                <th className="n">الكمية</th>
                <th className="n">الصافي</th>
                <th className="n">الضريبة</th>
              </tr>
            </thead>
            <tbody>
              {note.lines.map((l) => {
                const sold = invoice.lines.find((x) => x.lineNo === l.invoiceLineNo);
                return (
                  <tr key={l.lineNo}>
                    <td>
                      {sold?.description ?? itemLabel(items.byId.get(sold?.itemId ?? ''))}
                      {packHint(sold?.pack, items.byId.get(sold?.itemId ?? ''))}
                    </td>
                    <td className="n t-num">{qtyText(l.qty)}</td>
                    <td className="n t-num">{money(l.net)}</td>
                    <td className="n t-num">{money(l.tax)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2}>
                  <b>
                    الإجمالي {money(note.total)} {currency}
                  </b>
                </td>
                <td className="n t-num">{money(note.netTotal)}</td>
                <td className="n t-num">{money(note.taxTotal)}</td>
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
        warning={note.status === 'posted' ? paper.warning : 'مستند غير مرحّل — ليس إشعارًا دائنًا'}
        dates={[['التاريخ', note.date]]}
        customer={customers.byId.get(note.customerId) ?? null}
        lines={note.lines.map((l) => {
          const sold = invoice.lines.find((x) => x.lineNo === l.invoiceLineNo);
          return {
            key: l.lineNo,
            name: sold?.description ?? itemLabel(items.byId.get(sold?.itemId ?? '')),
            qty: l.qty,
            unitPrice: null,
            discount: null,
            net: l.net,
            tax: l.tax,
            taxRate: sold?.taxRate ?? null,
          };
        })}
        totals={note}
        notes={[`على الفاتورة ${invoice.number ?? ''} — السبب: ${note.reason}`]}
      />
      {asking === 'post' ? (
        <ConfirmDialog
          title="ترحيل الإشعار"
          confirm="تأكيد الترحيل"
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void post()}
        >
          سيُخفَّض رصيد العميل بمبلغ {money(note.total)} {currency} وتعود البضاعة للمخزون. لا يمكن
          التراجع بعد الترحيل.
        </ConfirmDialog>
      ) : null}
      {asking === 'delete' ? (
        <ConfirmDialog
          title="حذف المسودة"
          confirm="حذف نهائيًا"
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void remove()}
        >
          ستُحذف هذه المسودة ولا يمكن استرجاعها.
        </ConfirmDialog>
      ) : null}
    </>
  );
}
