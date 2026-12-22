'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  Fact,
  FailureAlert,
  isOpen,
  MNT,
  OrderBadges,
  useMntAccess,
  useMntSave,
  type Order,
} from '../../../../../components/maintenance/data';
import {
  CancelDialog,
  EditOrderDialog,
  FinishDialog,
  StartDialog,
} from '../../../../../components/maintenance/order-dialogs';
import { PartsSection } from '../../../../../components/maintenance/parts';
import { ConfirmDialog, money, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../../lib/format';
import { MAINTENANCE_ERRORS } from '../../../../../lib/messages/maintenance';

type Asking = 'start' | 'finish' | 'edit' | 'cancel' | 'reopen' | null;

export default function MaintenanceOrderPage() {
  const { id } = useParams<{ id: string }>();
  const { access, may } = useMntAccess();
  const order = useLoad(() => api<Order>(`${MNT}/orders/${id}`), id, MAINTENANCE_ERRORS);
  const [asking, setAsking] = useState<Asking>(null);
  const { busy, failure, save } = useMntSave();

  if (!order.data) return <Pending error={order.error} retry={order.reload} />;
  const o = order.data;
  const currency = access.company.baseCurrency;
  const open = isOpen(o.status);
  const work = o.can.work || o.can.manage;
  const done = () => {
    setAsking(null);
    order.reload();
  };
  const costs = (
    [
      ['قطع الغيار', o.partsCost],
      ['أجور العمالة', o.labourCost],
      ['تكلفة خارجية', o.externalCost],
      ['الإجمالي', o.totalCost],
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
            <Link href="/maintenance">أوامر الصيانة</Link>
          </p>
          <h1>{o.title}</h1>
          <p className="t-num t-muted">{o.number}</p>
        </div>
        <div className="t-row t-push mnt-side">
          <OrderBadges order={o} />
        </div>
      </div>
      <div className="t-row mnt-hits">
        {work && o.status === 'open' ? button('بدء العمل', 'start', 't-btn-primary') : null}
        {work && open
          ? button('إنهاء', 'finish', o.status === 'open' ? 't-btn-secondary' : 't-btn-primary')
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
            عادت المعدة للعمل
          </button>
        ) : null}
        {work && open ? button('تعديل', 'edit') : null}
        {o.can.manage && open ? button('إلغاء الأمر', 'cancel', 't-btn-danger-quiet') : null}
        {o.can.manage && o.status === 'done' ? button('إعادة فتح', 'reopen') : null}
      </div>
      {order.error ? <Alert tone="bad" title={order.error} /> : null}
      <FailureAlert failure={failure} />
      {o.closeReason ? <Alert tone="info" title={`سبب الإلغاء: ${o.closeReason}`} /> : null}

      <section className="t-panel">
        <dl className="t-facts t-panel-b">
          <Fact label="المعدة">
            {may('equipment.view') ? (
              <Link href={`/maintenance/equipment/${o.equipment.id}`}>{o.equipment.name}</Link>
            ) : (
              o.equipment.name
            )}{' '}
            <span className="t-num t-muted">{o.equipment.code}</span>
          </Fact>
          <Fact label="الفرع">{o.branch.name}</Fact>
          {o.description ? <Fact label="التفاصيل">{o.description}</Fact> : null}
          {o.plan ? (
            <Fact label="خطة الصيانة">
              {o.plan.title} · موعد {formatDate(o.planDue)}
            </Fact>
          ) : null}
          {o.reportedBy ? <Fact label="المبلّغ">{o.reportedBy.email}</Fact> : null}
          <Fact label="المسؤول">{o.assignee?.email ?? 'لم يُحدد'}</Fact>
          <Fact label="تاريخ البلاغ">{formatDateTime(o.createdAt)}</Fact>
          {o.dueDate ? <Fact label="الاستحقاق">{formatDate(o.dueDate)}</Fact> : null}
          {o.startedOn ? <Fact label="بدأ في">{formatDate(o.startedOn)}</Fact> : null}
          {o.finishedOn ? <Fact label="انتهى في">{formatDate(o.finishedOn)}</Fact> : null}
          {o.downFrom ? <Fact label="متوقفة منذ">{formatDateTime(o.downFrom)}</Fact> : null}
          {o.downTo ? <Fact label="عادت للعمل">{formatDateTime(o.downTo)}</Fact> : null}
          {o.downtimeHours !== null ? (
            <Fact label="مدة التوقف">
              <span className="t-num">{o.downtimeHours}</span> ساعة
            </Fact>
          ) : null}
          {o.workDone ? <Fact label="العمل الذي تم">{o.workDone}</Fact> : null}
          {o.vendor ? <Fact label="جهة خارجية">{o.vendor}</Fact> : null}
        </dl>
      </section>

      {costs.length ? (
        <section className="t-panel" aria-label="التكاليف">
          <div className="t-panel-h">
            <h2>التكاليف</h2>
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
              أجور العمالة والتكلفة الخارجية للمتابعة فقط ولا تُرحّل إلى الحسابات.
            </p>
          </div>
        </section>
      ) : null}

      <PartsSection order={o} onChanged={order.reload} />

      {asking === 'start' ? (
        <StartDialog order={o} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'finish' ? (
        <FinishDialog order={o} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'edit' ? (
        <EditOrderDialog order={o} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'cancel' ? (
        <CancelDialog order={o} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'reopen' ? (
        <ConfirmDialog
          title="إعادة فتح الأمر"
          confirm="إعادة فتح"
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
          يعود الأمر قيد التنفيذ، ويمكن تعديله وإرجاع قطع الغيار.
        </ConfirmDialog>
      ) : null}
    </>
  );
}
