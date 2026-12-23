'use client';

import { isZero } from '@trova/money';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  ConfirmDialog,
  Messages,
  StatusBadge,
  useAction,
  useLoad,
  useMoney,
} from '../../../../../components/sales/common';
import type { Invoice, ListRow, OpenInvoice } from '../../../../../components/sales/data';
import { DocSheet } from '../../../../../components/sales/doc-sheet';
import { ProjectLink } from '../../../../../components/projects/project-select';
import { printed } from '../../../../../components/e-invoicing/data';
import { EInvoicePanel } from '../../../../../components/e-invoicing/panel';
import { Alert, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const { money, currency } = useMoney();
  const doc = useLoad(async () => {
    const invoice = await api<Invoice>(`/v1/sales/invoices/${id}`);
    if (invoice.status !== 'posted') return { invoice, notes: [] as ListRow[], open: null };
    // Extras: the invoice still shows without the rights to them.
    const [notes, open] = await Promise.all([
      api<ListRow[]>(`/v1/sales/credit-notes?invoiceId=${id}`).catch(() => [] as ListRow[]),
      api<OpenInvoice[]>(`/v1/sales/receipts/open-invoices?customerId=${invoice.customerId}`).then(
        (l) => l.find((i) => i.id === id)?.open ?? '0',
        () => null,
      ),
    ]);
    return { invoice, notes, open };
  }, id);
  const [asking, setAsking] = useState<'post' | 'delete' | null>(null);
  const { busy, error, notice, run } = useAction();

  async function post() {
    await run(async () => {
      const r = await api<{ status: 'posted' | 'pending_approval'; number?: string }>(
        `/v1/sales/invoices/${id}/post`,
        { method: 'POST' },
      );
      return r.status === 'posted'
        ? `رُحّلت الفاتورة برقم ${r.number}.`
        : 'أُرسلت الفاتورة للموافقة. تُرحَّل بعد اعتمادها.';
    });
    setAsking(null);
    doc.reload();
  }

  async function remove() {
    const ok = await run(async () => {
      await api(`/v1/sales/invoices/${id}`, { method: 'DELETE' });
    });
    setAsking(null);
    if (ok) router.replace('/sales/invoices');
  }

  if (!doc.data) return doc.error ? <Alert tone="bad" title={doc.error} /> : <Loading />;
  const { invoice, notes, open } = doc.data;
  const draft = invoice.status === 'draft';
  const isDebit = Boolean(invoice.correctsInvoiceId);
  const paper = isDebit
    ? printed(invoice.eInvoice, 'debit-note', 'إشعار مدين')
    : printed(invoice.eInvoice, 'invoice', 'فاتورة مبيعات');
  // Not on an older server, nor where the Egyptian document for it is not built.
  const canDebit =
    invoice.status === 'posted' &&
    invoice.correctsInvoiceId === null &&
    !(access.company.countryCode === 'EG' && access.eInvoicing === 'test') &&
    can(access, 'sales.invoices.create');

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            {isDebit
              ? invoice.number
                ? `إشعار مدين ${invoice.number}`
                : 'مسودة إشعار مدين'
              : invoice.number
                ? `فاتورة ${invoice.number}`
                : 'مسودة فاتورة'}
          </h1>
          {open !== null ? (
            <p className="t-muted">
              {isZero(open) ? 'مسددة بالكامل' : `المتبقي ${money(open)} ${currency}`}
            </p>
          ) : null}
        </div>
        <div className="t-row t-push">
          <StatusBadge status={invoice.status} />
          {draft && can(access, 'sales.invoices.create') ? (
            <>
              <Link className="t-btn t-btn-secondary" href={`/sales/invoices/new?edit=${id}`}>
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
          {open !== null && !isZero(open) && can(access, 'sales.receipts.create') ? (
            <Link
              className="t-btn t-btn-secondary"
              href={`/sales/receipts/new?customer=${invoice.customerId}&invoice=${id}`}
            >
              تحصيل
            </Link>
          ) : null}
          {invoice.status === 'posted' && can(access, 'sales.invoices.create') ? (
            <Link className="t-btn t-btn-secondary" href={`/sales/credit-notes/new?invoice=${id}`}>
              إشعار دائن
            </Link>
          ) : null}
          {canDebit ? (
            <Link className="t-btn t-btn-secondary" href={`/sales/invoices/new?debit=${id}`}>
              إشعار مدين
            </Link>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            طباعة
          </button>
        </div>
      </div>
      <Messages error={error ?? doc.error} notice={notice} />
      {invoice.status === 'pending_approval' ? (
        <Alert tone="warn" title="الفاتورة بانتظار الموافقة">
          لا تُعدَّل ولا تُرحَّل حتى يُتخذ القرار من <Link href="/approvals">صندوق الموافقات</Link>.
        </Alert>
      ) : null}
      {invoice.status === 'rejected' ? (
        <Alert tone="bad" title="رُفضت الفاتورة">
          لا يمكن تعديلها. أنشئ فاتورة جديدة.
        </Alert>
      ) : null}
      {isDebit ? (
        <p className="t-muted">
          على الفاتورة{' '}
          <Link href={`/sales/invoices/${invoice.correctsInvoiceId}`}>
            {invoice.correctsNumber}
          </Link>
        </p>
      ) : null}
      <ProjectLink project={invoice.project} />
      <DocSheet
        customerId={invoice.customerId}
        lines={invoice.lines}
        totals={invoice}
        memo={
          isDebit
            ? [
                `إشعار مدين على الفاتورة ${invoice.correctsNumber}: ${invoice.correctionReason}`,
                invoice.memo,
              ]
                .filter(Boolean)
                .join('. ')
            : invoice.memo
        }
        dates={[
          ['التاريخ', invoice.date],
          ['الاستحقاق', invoice.dueDate],
        ]}
        print={{
          ...paper,
          number: invoice.number ?? null,
          warning: invoice.status === 'posted' ? paper.warning : 'مستند غير مرحّل — ليس فاتورة',
        }}
      />
      <EInvoicePanel eInvoice={invoice.eInvoice} onChanged={doc.reload} />
      {invoice.debitNotes?.length ? (
        <section className="t-panel">
          <div className="t-panel-h">إشعارات مدينة على الفاتورة</div>
          <div className="t-panel-b t-row">
            {invoice.debitNotes.map((n) => (
              <Link key={n.id} href={`/sales/invoices/${n.id}`} className="t-num">
                {n.number ??
                  (n.status === 'rejected'
                    ? 'مرفوض'
                    : n.status === 'pending_approval'
                      ? 'بانتظار الموافقة'
                      : 'مسودة')}{' '}
                ({money(n.total)})
              </Link>
            ))}
          </div>
        </section>
      ) : null}
      {notes.length ? (
        <section className="t-panel">
          <div className="t-panel-h">إشعارات دائنة على الفاتورة</div>
          <div className="t-panel-b t-row">
            {notes.map((n) => (
              <Link key={n.id} href={`/sales/credit-notes/${n.id}`} className="t-num">
                {n.number ?? 'مسودة'} ({money(n.total)})
              </Link>
            ))}
          </div>
        </section>
      ) : null}
      {asking === 'post' ? (
        <ConfirmDialog
          title="ترحيل الفاتورة"
          confirm="تأكيد الترحيل"
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void post()}
        >
          سيُصرف المخزون ويُسجَّل القيد بمبلغ {money(invoice.total)} {currency}. لا يمكن تعديل الفاتورة
          بعد الترحيل.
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
