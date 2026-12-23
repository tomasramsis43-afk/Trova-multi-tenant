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

function OrderView() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const kind = useSearchParams().get('kind') === 'order' ? 'order' : 'quote';
  const meta = DOC_KIND[kind];
  const state = useLoad(() => api<Order>(`${meta.api}/${id}`), `${kind}${id}`);
  const [asking, setAsking] = useState<'confirm' | 'cancel' | 'convert' | null>(null);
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
      if (action === 'cancel') return 'أُلغي المستند.';
      return r.status === 'confirmed' ? `أُكّد المستند برقم ${r.number}.` : 'أُرسل المستند للموافقة.';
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

  if (!state.data) return state.error ? <Alert tone="bad" title={state.error} /> : <Loading />;
  const doc = state.data;
  const canPost = can(access, 'sales.invoices.post');
  const canCreate = can(access, 'sales.invoices.create');
  // A deleted or rejected invoice gives its quantity back to a converted order.
  const convertible =
    kind === 'order'
      ? (doc.status === 'confirmed' || doc.status === 'converted') && open.length > 0
      : doc.status === 'confirmed';
  const invoiceIds = doc.invoiceIds ?? (doc.invoiceId ? [doc.invoiceId] : []);

  return (
    <>
      <div className="t-ph">
        <h1>{doc.number ? `${meta.one} ${doc.number}` : `مسودة ${meta.one}`}</h1>
        <div className="t-row t-push">
          <StatusBadge status={doc.status} />
          {doc.status === 'draft' && canCreate ? (
            <Link
              className="t-btn t-btn-secondary"
              href={`/sales/orders/new?kind=${kind}&edit=${id}`}
            >
              تعديل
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
              إلغاء المستند
            </button>
          ) : null}
          {doc.status === 'draft' && canPost ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => setAsking('confirm')}
            >
              تأكيد
            </button>
          ) : null}
          {kind === 'order' &&
          doc.status === 'confirmed' &&
          !doc.projectId &&
          !invoiceIds.length ? (
            <CreateFromOrder orderId={id} number={doc.number} />
          ) : null}
          {convertible && canCreate ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => setAsking('convert')}
            >
              {kind === 'quote' ? 'تحويل إلى أمر بيع' : 'إصدار فاتورة'}
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            طباعة
          </button>
        </div>
      </div>
      <Messages error={error ?? state.error} notice={notice} />
      {doc.status === 'pending_approval' ? (
        <Alert tone="warn" title="المستند بانتظار الموافقة">
          القرار من <Link href="/approvals">صندوق الموافقات</Link>.
        </Alert>
      ) : null}
      {invoiceIds.map((invoiceId, i) => (
        <p key={invoiceId}>
          <Link href={`/sales/invoices/${invoiceId}`}>
            {invoiceIds.length > 1
              ? `فاتورة ${i + 1} من هذا الأمر`
              : 'الفاتورة الصادرة من هذا الأمر'}
          </Link>
        </p>
      ))}
      {doc.leadId && access.modules.includes('crm') && can(access, 'crm.leads.view') ? (
        <p>
          <Link href={`/crm/${doc.leadId}`}>الفرصة التي صدر لها العرض</Link>
        </p>
      ) : null}
      {doc.sourceId ? (
        <p>
          <Link href={DOC_KIND.quote.page(doc.sourceId)}>عرض السعر الأصلي</Link>
        </p>
      ) : null}
      <ProjectLink project={doc.project} />
      <DocSheet
        customerId={doc.customerId}
        lines={doc.lines}
        totals={doc}
        memo={doc.memo}
        dates={[
          ['التاريخ', doc.date],
          ['صالح حتى', doc.validUntil],
        ]}
        print={{
          title: meta.one,
          number: doc.number ?? null,
          warning:
            doc.status === 'confirmed' || doc.status === 'converted'
              ? null
              : doc.status === 'cancelled'
                ? 'مستند ملغى'
                : 'مستند غير مؤكد',
        }}
      />
      {asking === 'confirm' ? (
        <ConfirmDialog
          title="تأكيد المستند"
          confirm="تأكيد المستند"
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void act('confirm')}
        >
          بعد التأكيد يأخذ المستند رقمًا ولا يمكن تعديله.
        </ConfirmDialog>
      ) : null}
      {asking === 'cancel' ? (
        <ConfirmDialog
          title="إلغاء المستند"
          confirm="نعم، ألغِه"
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void act('cancel')}
        >
          لا يمكن استرجاع المستند بعد إلغائه.
        </ConfirmDialog>
      ) : null}
      {asking === 'convert' ? (
        <Dialog
          title={kind === 'quote' ? 'تحويل إلى أمر بيع' : 'إصدار فاتورة'}
          onClose={() => setAsking(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setAsking(null)}>
                تراجع
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy || !date}
                onClick={() => void convert()}
              >
                إنشاء المسودة
              </button>
            </>
          }
        >
          <Field
            label={kind === 'quote' ? 'تاريخ أمر البيع' : 'تاريخ الفاتورة'}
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
