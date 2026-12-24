'use client';

import { isZero } from '@trova/money';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import {
  ConfirmDialog,
  Messages,
  StatusBadge,
  useAction,
  useLoad,
} from '../../../../../components/sales/common';
import { InvoiceQty, remainingQty } from '../../../../../components/sales/invoice-qty';
import { ProduceForOrder } from '../../../../../components/manufacturing/from-sales-order';
import { CreateFromOrder } from '../../../../../components/projects/from-order';
import { ProjectLink } from '../../../../../components/projects/project-select';
import type { Order } from '../../../../../components/sales/data';
import { DOC_KIND } from '../../../../../components/sales/doc-editor';
import { DocSheet } from '../../../../../components/sales/doc-sheet';
import { Alert, Dialog, Field, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { today } from '../../../../../lib/ledger';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';
import { tr } from '../../../../../lib/i18n';

function OrderView() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const kind = useSearchParams().get('kind') === 'order' ? 'order' : 'quote';
  const meta = DOC_KIND[kind];
  const state = useLoad(() => api<Order>(`${meta.api}/${id}`), `${kind}${id}`);
  const [asking, setAsking] = useState<'confirm' | 'cancel' | 'convert' | 'close' | null>(null);
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(today());
  const [qtys, setQtys] = useState<Record<number, string>>({});
  const { busy, error, notice, run } = useAction();

  const open =
    kind === 'order' ? (state.data?.lines ?? []).filter((l) => !isZero(remainingQty(l))) : [];

  async function act(action: 'confirm' | 'cancel') {
    await run(async () => {
      const r = await api<{ status?: string; number?: string }>(`${meta.api}/${id}/${action}`, {
        method: 'POST',
      });
      if (action === 'cancel') return tr('أُلغي المستند.');
      return r.status === 'confirmed'
        ? tr('أُكّد المستند برقم {number}.', { number: r.number ?? '' })
        : tr('أُرسل المستند للموافقة.');
    });
    setAsking(null);
    state.reload();
  }

  async function convert() {
    const ok = await run(async () => {
      const r = await api<{ id: string }>(`${meta.api}/${id}/convert`, {
        method: 'POST',
        body: {
          date,
          // Sent only when something was changed: left out, all that remains is invoiced.
          ...(Object.keys(qtys).length
            ? {
                lines: open.map((l) => ({
                  lineNo: l.lineNo,
                  qty: qtys[l.lineNo] ?? remainingQty(l),
                })),
              }
            : {}),
        },
      });
      router.push(DOC_KIND[kind === 'quote' ? 'order' : 'invoice'].page(r.id));
    });
    if (!ok) setAsking(null);
  }

  async function close() {
    await run(async () => {
      await api(`${meta.api}/${id}/close`, { method: 'POST', body: { reason: reason.trim() } });
      return tr('أُقفل المتبقي من الأمر.');
    });
    setAsking(null);
    state.reload();
  }

  if (!state.data) return state.error ? <Alert tone="bad" title={state.error} /> : <Loading />;
  const doc = state.data;
  const canPost = can(access, 'sales.invoices.post');
  const canCreate = can(access, 'sales.invoices.create');
  // A deleted or rejected invoice gives its quantity back to a converted order.
  const convertible =
    kind === 'order'
      ? !doc.closedAt &&
        (doc.status === 'confirmed' || doc.status === 'converted') &&
        open.length > 0
      : doc.status === 'confirmed';
  const invoiceIds = doc.invoiceIds ?? (doc.invoiceId ? [doc.invoiceId] : []);

  return (
    <>
      <div className="t-ph">
        <h1>
          {doc.number ? `${tr(meta.one)} ${doc.number}` : tr('مسودة {one}', { one: tr(meta.one) })}
        </h1>
        <div className="t-row t-push">
          <StatusBadge status={doc.status} />
          {doc.status === 'draft' && canCreate ? (
            <Link
              className="t-btn t-btn-secondary"
              href={`/sales/orders/new?kind=${kind}&edit=${id}`}
            >
              {tr('تعديل')}
            </Link>
          ) : null}
          {(doc.status === 'draft' || doc.status === 'confirmed') &&
          canPost &&
          !invoiceIds.length ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              disabled={busy}
              onClick={() => setAsking('cancel')}
            >
              {tr('إلغاء المستند')}
            </button>
          ) : null}
          {doc.status === 'draft' && canPost ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => setAsking('confirm')}
            >
              {tr('تأكيد')}
            </button>
          ) : null}
          {kind === 'order' &&
          convertible &&
          access.modules.includes('manufacturing') &&
          can(access, 'manufacturing.orders.manage') ? (
            <ProduceForOrder salesOrderId={id} />
          ) : null}
          {kind === 'order' &&
          doc.status === 'confirmed' &&
          !doc.projectId &&
          !invoiceIds.length ? (
            <CreateFromOrder orderId={id} number={doc.number} />
          ) : null}
          {kind === 'order' &&
          doc.status === 'confirmed' &&
          canPost &&
          invoiceIds.length > 0 &&
          open.length > 0 ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              disabled={busy}
              onClick={() => setAsking('close')}
            >
              {tr('إقفال المتبقي')}
            </button>
          ) : null}
          {convertible && canCreate ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => setAsking('convert')}
            >
              {kind === 'quote' ? tr('تحويل إلى أمر بيع') : tr('إصدار فاتورة')}
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            {tr('طباعة', undefined, 'action')}
          </button>
        </div>
      </div>
      <Messages error={error ?? state.error} notice={notice} />
      {doc.status === 'pending_approval' ? (
        <Alert tone="warn" title={tr('المستند بانتظار الموافقة')}>
          {tr('القرار من')} <Link href="/approvals">{tr('صندوق الموافقات')}</Link>.
        </Alert>
      ) : null}
      {doc.closedAt ? (
        <Alert tone="warn" title={tr('أُقفل المتبقي من هذا الأمر ولن يُفوتر.')}>
          {doc.closeReason}
        </Alert>
      ) : null}
      {invoiceIds.map((invoiceId, i) => (
        <p key={invoiceId}>
          <Link href={`/sales/invoices/${invoiceId}`}>
            {invoiceIds.length > 1
              ? tr('فاتورة {n} من هذا الأمر', { n: i + 1 })
              : tr('الفاتورة الصادرة من هذا الأمر')}
          </Link>
        </p>
      ))}
      {doc.leadId && access.modules.includes('crm') && can(access, 'crm.leads.view') ? (
        <p>
          <Link href={`/crm/${doc.leadId}`}>{tr('الفرصة التي صدر لها العرض')}</Link>
        </p>
      ) : null}
      {doc.sourceId ? (
        <p>
          <Link href={DOC_KIND.quote.page(doc.sourceId)}>{tr('عرض السعر الأصلي')}</Link>
        </p>
      ) : null}
      <ProjectLink project={doc.project} />
      <DocSheet
        customerId={doc.customerId}
        lines={doc.lines}
        totals={doc}
        memo={doc.memo}
        dates={[
          ['التاريخ', doc.date], // i18n-ignore
          ['صالح حتى', doc.validUntil], // i18n-ignore
        ]}
        print={{
          title: meta.one,
          number: doc.number ?? null,
          warning:
            doc.status === 'confirmed' || doc.status === 'converted'
              ? null
              : doc.status === 'cancelled'
                ? 'مستند ملغى' // i18n-ignore
                : 'مستند غير مؤكد', // i18n-ignore
        }}
      />
      {asking === 'confirm' ? (
        <ConfirmDialog
          title={tr('تأكيد المستند')}
          confirm={tr('تأكيد المستند')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void act('confirm')}
        >
          {tr('بعد التأكيد يأخذ المستند رقمًا ولا يمكن تعديله.')}
        </ConfirmDialog>
      ) : null}
      {asking === 'cancel' ? (
        <ConfirmDialog
          title={tr('إلغاء المستند')}
          confirm={tr('نعم، ألغِه')}
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void act('cancel')}
        >
          {tr('لا يمكن استرجاع المستند بعد إلغائه.')}
        </ConfirmDialog>
      ) : null}
      {asking === 'close' ? (
        <ConfirmDialog
          title={tr('إقفال المتبقي')}
          confirm={tr('تأكيد الإقفال')}
          danger
          busy={busy || !reason.trim()}
          onClose={() => setAsking(null)}
          onConfirm={() => void close()}
        >
          {tr('لن يمكن فوترة الكميات المتبقية بعد الإقفال.')}
          <Field
            label={tr('السبب')}
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
          />
        </ConfirmDialog>
      ) : null}
      {asking === 'convert' ? (
        <Dialog
          title={kind === 'quote' ? tr('تحويل إلى أمر بيع') : tr('إصدار فاتورة')}
          onClose={() => setAsking(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setAsking(null)}>
                {tr('تراجع')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy || !date}
                onClick={() => void convert()}
              >
                {tr('إنشاء المسودة')}
              </button>
            </>
          }
        >
          <Field
            label={kind === 'quote' ? tr('تاريخ أمر البيع') : tr('تاريخ الفاتورة')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          {kind === 'order' ? <InvoiceQty lines={open} value={qtys} onChange={setQtys} /> : null}
        </Dialog>
      ) : null}
    </>
  );
}

export default function OrderPage() {
  return (
    <Suspense fallback={<Loading />}>
      <OrderView />
    </Suspense>
  );
}
