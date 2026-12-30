'use client';

import { Attachments } from '../../../../../components/attachments/attachments';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  Fact,
  FailureAlert,
  isOpen,
  MNT,
  OrderBadges,
  useMntAccess,
  useMntSave,
  type Options,
  type Order,
} from '../../../../../components/maintenance/data';
import {
  CancelDialog,
  EditOrderDialog,
  FinishDialog,
  StartDialog,
} from '../../../../../components/maintenance/order-dialogs';
import { InvoiceDialog } from '../../../../../components/maintenance/invoice-dialog';
import { PartsSection } from '../../../../../components/maintenance/parts';
import { QuotePaper, QuoteSection } from '../../../../../components/maintenance/quote';
import { SignatureDialog } from '../../../../../components/maintenance/signature-pad';
import { useSeller } from '../../../../../components/print/a4-document';
import { VisitDialog } from '../../../../../components/maintenance/visit-dialog';
import { VisitPaper } from '../../../../../components/maintenance/visit-paper';
import { ConfirmDialog, money, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { journeyOf } from '../../../../../lib/journey';
import { can } from '../../../../../lib/nav';
import { formatDate, formatDateTime } from '../../../../../lib/format';
import { MAINTENANCE_ERRORS } from '../../../../../lib/messages/maintenance';
import { tr } from '../../../../../lib/i18n';

type Asking =
  | 'start'
  | 'finish'
  | 'edit'
  | 'cancel'
  | 'reopen'
  | 'invoice'
  | 'visit'
  | 'sign'
  | 'unsign'
  | null;

export default function MaintenanceOrderPage() {
  const { id } = useParams<{ id: string }>();
  const { access, may } = useMntAccess();
  const router = useRouter();
  const order = useLoad(() => api<Order>(`${MNT}/orders/${id}`), id, MAINTENANCE_ERRORS);
  const [asking, setAsking] = useState<Asking>(null);
  const { busy, failure, save } = useMntSave();
  const [paper, setPaper] = useState<'visit' | 'quote'>('visit');
  // Fetched with the page, so it is there when the quote is printed.
  const seller = useSeller();
  const options = useLoad(
    () => (may('orders.manage') ? api<Options>(`${MNT}/options`) : Promise.resolve(null)),
    String(may('orders.manage')),
    MAINTENANCE_ERRORS,
  );

  if (!order.data) return <Pending error={order.error} retry={order.reload} />;
  const o = order.data;
  const currency = access.company.baseCurrency;
  const open = isOpen(o.status);
  const work = o.can.work || o.can.manage;
  const canInvoice =
    o.status === 'done' &&
    Boolean(o.customer) &&
    !o.invoice &&
    o.can.manage &&
    access.modules.includes('sales') &&
    can(access, 'sales.invoices.create');
  const done = () => {
    setAsking(null);
    order.reload();
  };
  const shop = journeyOf(access.company.sector)?.kind === 'service';
  // A repair shop hands the device over as it finishes: the invoice opens straight after.
  const finished = () => {
    done();
    if (
      shop &&
      o.customer &&
      o.can.manage &&
      access.modules.includes('sales') &&
      can(access, 'sales.invoices.create')
    ) {
      setAsking('invoice');
    }
  };
  const costs = (
    [
      [tr('قطع الغيار'), o.partsCost],
      [tr('أجور العمالة'), o.labourCost],
      [tr('تكلفة خارجية'), o.externalCost],
      [tr('الإجمالي'), o.totalCost],
    ] as [string, string | null][]
  ).filter((c): c is [string, string] => c[1] !== null);
  const button = (label: string, ask: Asking, tone = 't-btn-secondary') => (
    <button type="button" className={`t-btn ${tone}`} onClick={() => setAsking(ask)}>
      {label}
    </button>
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/maintenance">{tr('أوامر الصيانة')}</Link>
          </p>
          <h1>{o.title}</h1>
          <p className="t-num t-muted">{o.number}</p>
        </div>
        <div className="t-row t-push mnt-side">
          <OrderBadges order={o} />
        </div>
      </div>
      <div className="t-row mnt-hits">
        {work && o.status === 'open' && o.quote?.status !== 'pending'
          ? button(tr('بدء العمل'), 'start', 't-btn-primary')
          : null}
        {work && open && o.quote?.status !== 'pending'
          ? button(tr('إنهاء'), 'finish', o.status === 'open' ? 't-btn-secondary' : 't-btn-primary')
          : null}
        {work && open && o.isDown ? (
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy}
            onClick={() =>
              void save(async () => {
                await api(`${MNT}/orders/${o.id}`, {
                  method: 'PATCH',
                  body: { downTo: new Date().toISOString() },
                });
                order.reload();
              })
            }
          >
            {tr('عادت المعدة للعمل')}
          </button>
        ) : null}
        {work && open ? button(tr('تعديل'), 'edit') : null}
        {o.can.manage && open && o.visitAt !== undefined
          ? button(tr('جدولة الزيارة'), 'visit')
          : null}
        {work && o.status === 'done' && o.signature === null
          ? button(tr('توقيع العميل'), 'sign')
          : null}
        <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
          {tr('طباعة تقرير الزيارة')}
        </button>
        {o.can.manage && open ? button(tr('إلغاء الأمر'), 'cancel', 't-btn-danger-quiet') : null}
        {canInvoice
          ? button(shop ? tr('تسليم وفاتورة') : tr('فاتورة للعميل'), 'invoice', 't-btn-primary')
          : null}
        {o.can.manage && o.status === 'done' && !o.invoice
          ? button(tr('إعادة فتح'), 'reopen')
          : null}
      </div>
      {order.error ? <Alert tone="bad" title={order.error} /> : null}
      <FailureAlert failure={failure} />
      {paper === 'quote' && o.quote && 'total' in o.quote ? (
        <QuotePaper order={o} quote={o.quote} seller={seller} />
      ) : (
        <VisitPaper order={o} />
      )}
      <QuoteSection
        order={o}
        onChange={() => order.reload()}
        onPrint={() => {
          setPaper('quote');
          window.addEventListener('afterprint', () => setPaper('visit'), { once: true });
          // The paper mounts first.
          setTimeout(() => window.print(), 100);
        }}
      />
      {asking === 'visit' && options.data ? (
        <VisitDialog
          order={{
            id: o.id,
            visitAt: o.visitAt,
            visitMinutes: o.visitMinutes,
            assigneeId: o.assignee?.userId ?? null,
          }}
          people={options.data.people}
          onClose={() => setAsking(null)}
          onDone={done}
        />
      ) : null}
      {asking === 'unsign' ? (
        <ConfirmDialog
          title={tr('حذف التوقيع')}
          confirm={tr('حذف التوقيع')}
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void save(async () => {
              await api(`${MNT}/orders/${o.id}/signature`, { method: 'DELETE' });
              done();
            })
          }
        >
          {tr('يُحذف توقيع العميل نهائيًا، ويلزم أن يوقّع من جديد.')}
        </ConfirmDialog>
      ) : null}
      {asking === 'sign' ? (
        <SignatureDialog
          orderId={o.id}
          name={o.customer?.nameAr}
          onClose={() => setAsking(null)}
          onDone={done}
        />
      ) : null}
      {o.closeReason ? (
        <Alert
          tone="info"
          title={tr('سبب الإلغاء: {closeReason}', { closeReason: o.closeReason })}
        />
      ) : null}

      <section className="t-panel">
        <dl className="t-facts t-panel-b">
          <Fact label={shop ? tr('الجهاز') : tr('المعدة')}>
            {may('equipment.view') ? (
              <Link href={`/maintenance/equipment/${o.equipment.id}`}>{o.equipment.name}</Link>
            ) : (
              o.equipment.name
            )}{' '}
            <span className="t-num t-muted">{o.equipment.code}</span>
          </Fact>
          <Fact label={tr('الفرع')}>{o.branch.name}</Fact>
          {o.customer ? <Fact label={tr('العميل')}>{o.customer.nameAr}</Fact> : null}
          {o.invoice ? (
            <Fact label={tr('فاتورة المبيعات')}>
              <Link href={`/sales/invoices/${o.invoice.id}`}>
                {o.invoice.number ?? tr('مسودة')}
              </Link>
            </Fact>
          ) : null}
          {o.description ? <Fact label={tr('التفاصيل')}>{o.description}</Fact> : null}
          {o.contract ? (
            <Fact label={tr('عقد الصيانة')}>
              <Link href={`/maintenance/contracts/${o.contract.id}`}>
                <span className="t-num">{o.contract.number}</span>
              </Link>{' '}
              · {o.contract.includesParts ? tr('قطع الغيار مشمولة') : tr('قطع الغيار غير مشمولة')}
            </Fact>
          ) : null}
          {o.plan ? (
            <Fact label={tr('خطة الصيانة')}>
              {o.plan.title} · {tr('موعد {date}', { date: formatDate(o.planDue) })}
            </Fact>
          ) : null}
          {o.reportedBy ? <Fact label={tr('المبلّغ')}>{o.reportedBy.email}</Fact> : null}
          <Fact label={tr('المسؤول')}>{o.assignee?.email ?? tr('لم يُحدد')}</Fact>
          <Fact label={tr('تاريخ البلاغ')}>{formatDateTime(o.createdAt)}</Fact>
          {o.dueDate ? <Fact label={tr('الاستحقاق')}>{formatDate(o.dueDate)}</Fact> : null}
          {o.planParts?.length ? (
            <Fact label={tr('قطع الخطة')}>
              {o.planParts.map((x) => `${x.nameAr} × ${x.qty}`).join(' · ')}
            </Fact>
          ) : null}
          {o.visitAt ? <Fact label={tr('موعد الزيارة')}>{formatDateTime(o.visitAt)}</Fact> : null}
          {o.signature ? (
            <Fact label={tr('توقيع العميل')}>
              <img
                src={`data:image/png;base64,${o.signature.image}`}
                alt={tr('توقيع العميل')}
                style={{ maxWidth: 200, background: '#fff', display: 'block' }}
              />
              {o.signature.signerName} · {formatDateTime(o.signature.signedAt)}
              {o.can.manage ? (
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet t-btn-sm"
                  disabled={busy}
                  onClick={() => setAsking('unsign')}
                >
                  {tr('حذف التوقيع')}
                </button>
              ) : null}
            </Fact>
          ) : null}
          {o.startedOn ? <Fact label={tr('بدأ في')}>{formatDate(o.startedOn)}</Fact> : null}
          {o.finishedOn ? <Fact label={tr('انتهى في')}>{formatDate(o.finishedOn)}</Fact> : null}
          {o.downFrom ? <Fact label={tr('متوقفة منذ')}>{formatDateTime(o.downFrom)}</Fact> : null}
          {o.downTo ? <Fact label={tr('عادت للعمل')}>{formatDateTime(o.downTo)}</Fact> : null}
          {o.downtimeHours !== null ? (
            <Fact label={tr('مدة التوقف')}>
              <span className="t-num">{o.downtimeHours}</span> {tr('ساعة', undefined, 'downtime')}
            </Fact>
          ) : null}
          {o.workDone ? <Fact label={tr('العمل الذي تم')}>{o.workDone}</Fact> : null}
          {o.vendor ? <Fact label={tr('جهة خارجية')}>{o.vendor}</Fact> : null}
        </dl>
      </section>

      {costs.length ? (
        <section className="t-panel" aria-label={tr('التكاليف')}>
          <div className="t-panel-h">
            <h2>{tr('التكاليف')}</h2>
          </div>
          <div className="t-panel-b">
            <dl className="t-facts">
              {costs.map(([label, value]) => (
                <Fact key={label} label={label}>
                  <span className="t-num">{money(value, currency)}</span>
                </Fact>
              ))}
            </dl>
            <p className="t-muted">
              {tr('أجور العمالة والتكلفة الخارجية للمتابعة فقط ولا تُرحّل إلى الحسابات.')}
            </p>
          </div>
        </section>
      ) : null}

      <PartsSection order={o} onChanged={order.reload} />
      {/* The server also decides who: the reporter, the assignee or a manager. */}
      <Attachments
        kind="maintenance-orders"
        id={o.id}
        canWrite={open}
        canDelete={open || o.can.manage}
      />

      {asking === 'invoice' ? (
        <InvoiceDialog
          order={o}
          onClose={() => setAsking(null)}
          onDone={(invoice) => router.push(`/sales/invoices/${invoice}`)}
        />
      ) : null}
      {asking === 'start' ? (
        <StartDialog order={o} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'finish' ? (
        <FinishDialog order={o} onClose={() => setAsking(null)} onDone={finished} />
      ) : null}
      {asking === 'edit' ? (
        <EditOrderDialog order={o} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'cancel' ? (
        <CancelDialog order={o} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'reopen' ? (
        <ConfirmDialog
          title={tr('إعادة فتح الأمر')}
          confirm={tr('إعادة فتح')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            void save(async () => {
              await api(`${MNT}/orders/${o.id}/reopen`, { method: 'POST', body: {} });
              order.reload();
            });
          }}
        >
          {tr('يعود الأمر قيد التنفيذ، ويمكن تعديله وإرجاع قطع الغيار.')}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
