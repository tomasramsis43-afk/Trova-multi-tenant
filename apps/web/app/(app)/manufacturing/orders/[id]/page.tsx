'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  FailureAlert,
  MFG,
  ORDER_STATUS,
  qty,
  total,
  useMfgAccess,
  useMfgSave,
  type OrderDetail,
  type OrderMaterial,
} from '../../../../../components/manufacturing/data';
import { OrderDialog } from '../../../../../components/manufacturing/order-dialog';
import { StepDialog } from '../../../../../components/manufacturing/step-dialog';
import {
  DialogButtons,
  money,
  Pending,
  StatusBadge,
  useLoad,
} from '../../../../../components/purchases/common';
import { Alert, Dialog, Field } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { today } from '../../../../../lib/ledger';
import { MANUFACTURING_ERRORS } from '../../../../../lib/messages/manufacturing';
import { can } from '../../../../../lib/nav';

type Asking = 'start' | 'finish' | 'edit' | 'cancel' | 'reverse' | null;

export default function ProductionOrderPage() {
  const { id } = useParams<{ id: string }>();
  const { access, may } = useMfgAccess();
  const order = useLoad(() => api<OrderDetail>(`${MFG}/orders/${id}`), id, MANUFACTURING_ERRORS);
  const [asking, setAsking] = useState<Asking>(null);

  if (!order.data) return <Pending error={order.error} retry={order.reload} />;
  const o = order.data;
  const currency = access.company.baseCurrency;
  const manage = may('orders.manage');
  const open = o.status === 'planned' || o.status === 'in_progress';
  const costs = may('costs.view');
  const journal = access.modules.includes('accounting') && can(access, 'accounting.journal.view');
  const done = () => {
    setAsking(null);
    order.reload();
  };
  const costOf = (m: OrderMaterial) =>
    m.consumed.length && m.consumed.every((c) => c.cost !== null)
      ? total(m.consumed.map((c) => c.cost!))
      : null;
  const issued = o.materials.map(costOf).filter((c): c is string => c !== null);
  const materialCost = o.materialCost ?? (issued.length ? total(issued) : null);
  const summary: [string, string | null][] = [
    [o.status === 'in_progress' ? 'خامات صُرفت' : 'الخامات', materialCost],
    [open ? 'أجور مخططة' : 'أجور التصنيع', o.labourCost],
    [open ? 'مصاريف مخططة' : 'مصاريف التصنيع', o.overheadCost],
    ['تكلفة الإنتاج', o.productCost],
    ['تكلفة الوحدة', o.unitCost],
  ];
  const shown = summary.filter((s): s is [string, string] => s[1] !== null);

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/manufacturing">أوامر الإنتاج</Link>
          </p>
          <h1>{o.item.nameAr}</h1>
          <p className="t-num t-muted">{o.number}</p>
        </div>
        <div className="t-row t-push">
          <StatusBadge status={o.status} of={ORDER_STATUS} />
          {manage && o.status === 'planned' ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={() => setAsking('start')}
              >
                بدء الإنتاج
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('finish')}
              >
                إنتاج وإنهاء مباشرة
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('edit')}
              >
                تعديل
              </button>
            </>
          ) : null}
          {manage && o.status === 'in_progress' ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setAsking('finish')}
            >
              إنهاء الإنتاج
            </button>
          ) : null}
          {manage && open ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('cancel')}
            >
              إلغاء الأمر
            </button>
          ) : null}
          {may('orders.reverse') && o.status === 'done' ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('reverse')}
            >
              عكس
            </button>
          ) : null}
        </div>
      </div>
      {order.error ? <Alert tone="bad" title={order.error} /> : null}
      {o.closeReason ? (
        <Alert
          tone="info"
          title={
            o.status === 'reversed'
              ? `عُكس بتاريخ ${formatDate(o.reversedOn)}: ${o.closeReason}`
              : `سبب الإلغاء: ${o.closeReason}`
          }
        />
      ) : null}

      <section className="t-panel">
        <dl className="t-facts t-panel-b">
          <Fact label="الكمية المطلوبة">
            <span className="t-num">{qty(o.plannedQty)}</span> {o.item.baseUnit}
          </Fact>
          {o.producedQty !== null ? (
            <Fact label="الكمية المنتجة">
              <span className="t-num">{qty(o.producedQty)}</span> {o.item.baseUnit}
              {/[1-9]/.test(o.scrapQty) ? ` · تالف ${qty(o.scrapQty)}` : ''}
            </Fact>
          ) : null}
          <Fact label="التاريخ المخطط">{formatDate(o.plannedDate)}</Fact>
          {o.startedOn ? <Fact label="بدأ في">{formatDate(o.startedOn)}</Fact> : null}
          {o.finishedOn ? <Fact label="انتهى في">{formatDate(o.finishedOn)}</Fact> : null}
          <Fact label="مستودع الخامات">{o.warehouse.name}</Fact>
          <Fact label="مستودع المنتج">{o.outputWarehouse.name}</Fact>
          {o.notes ? <Fact label="ملاحظات">{o.notes}</Fact> : null}
        </dl>
      </section>

      <section className="t-panel" aria-label="الخامات">
        <div className="t-panel-h">
          <h2>الخامات</h2>
        </div>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>المادة</th>
                <th className="n">المخطط</th>
                {open ? (
                  <>
                    <th className="n">المتاح</th>
                    <th className="n">الناقص</th>
                  </>
                ) : null}
                <th className="n">المستهلك</th>
                {costs ? <th className="n">التكلفة</th> : null}
              </tr>
            </thead>
            <tbody>
              {o.materials.map((m) => {
                const lots = m.consumed.filter((c) => c.lotCode);
                const cost = costOf(m);
                return (
                  <tr key={m.itemId}>
                    <td style={{ minWidth: 150 }}>
                      {m.nameAr} <span className="t-muted">({m.baseUnit})</span>
                      {lots.length ? (
                        <span className="t-muted" style={{ display: 'block' }}>
                          {lots.map((c) => `${c.lotCode}: ${qty(c.qty)}`).join('، ')}
                        </span>
                      ) : null}
                    </td>
                    <td className="n t-num">{qty(m.plannedQty)}</td>
                    {open ? (
                      <>
                        <td className="n t-num">{qty(m.onHand)}</td>
                        <td className="n">
                          {/[1-9]/.test(m.short) ? (
                            <span className="t-badge is-warn">{qty(m.short)}</span>
                          ) : null}
                        </td>
                      </>
                    ) : null}
                    <td className="n t-num">
                      {m.consumed.length ? qty(total(m.consumed.map((c) => c.qty))) : ''}
                    </td>
                    {costs ? (
                      <td className="n t-num">{cost !== null ? money(cost, currency) : ''}</td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {o.outputs.length ? (
        <section className="t-panel" aria-label="المنتج التام">
          <div className="t-panel-h">
            <h2>المنتج التام</h2>
          </div>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>التشغيلة</th>
                  <th>الانتهاء</th>
                  <th className="n">الكمية</th>
                  {costs ? <th className="n">التكلفة</th> : null}
                </tr>
              </thead>
              <tbody>
                {o.outputs.map((out, i) => (
                  <tr key={i}>
                    <td className="t-num">{out.lotCode ?? ''}</td>
                    <td className="t-num">{formatDate(out.expiryDate)}</td>
                    <td className="n t-num">{qty(out.qty)}</td>
                    {costs ? (
                      <td className="n t-num">
                        {out.cost !== null ? money(out.cost, currency) : ''}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {shown.length ? (
        <section className="t-panel" aria-label="ملخص التكلفة">
          <div className="t-panel-h">
            <h2>ملخص التكلفة</h2>
          </div>
          <dl className="t-facts t-panel-b">
            {shown.map(([label, value]) => (
              <Fact key={label} label={label}>
                <span className="t-num">{money(value, currency)}</span>
              </Fact>
            ))}
          </dl>
        </section>
      ) : null}

      {journal && o.entries.length ? (
        <section className="t-panel" aria-label="القيود">
          <div className="t-panel-h">
            <h2>القيود</h2>
          </div>
          <div className="t-panel-b t-row">
            {o.entries.map((e) => (
              <Link key={e.id} href={`/accounting/journal/${e.id}`}>
                <span className="t-num">{e.number ?? formatDate(e.date)}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {asking === 'start' || asking === 'finish' ? (
        <StepDialog order={o} mode={asking} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'edit' ? (
        <OrderDialog order={o} onClose={() => setAsking(null)} onSaved={done} />
      ) : null}
      {asking === 'cancel' || asking === 'reverse' ? (
        <CloseDialog order={o} mode={asking} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function CloseDialog({
  order,
  mode,
  onClose,
  onDone,
}: {
  order: OrderDetail;
  mode: 'cancel' | 'reverse';
  onClose: () => void;
  onDone: () => void;
}) {
  const reverse = mode === 'reverse';
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(today());
  const { busy, failure, save } = useMfgSave(
    new Map([
      [order.item.id, order.item.nameAr],
      ...order.materials.map((m) => [m.itemId, m.nameAr] as [string, string]),
    ]),
  );
  const finished = order.finishedOn?.slice(0, 10);
  const valid = !reverse || Boolean(reason.trim() && date && (!finished || date >= finished));

  return (
    <Dialog
      title={reverse ? 'عكس أمر الإنتاج' : 'إلغاء أمر الإنتاج'}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          label={reverse ? 'تأكيد العكس' : 'تأكيد الإلغاء'}
          onSave={() =>
            void save(async () => {
              await api(`${MFG}/orders/${order.id}/${mode}`, {
                method: 'POST',
                body: reverse
                  ? { date, reason: reason.trim() }
                  : reason.trim()
                    ? { reason: reason.trim() }
                    : {},
              });
              onDone();
            })
          }
        />
      }
    >
      <p>
        {reverse
          ? 'يخرج المنتج التام من المخزون وترجع الخامات إليه بتكلفتها، ويُرحَّل قيد عكسي.'
          : order.status === 'in_progress'
            ? 'ترجع الخامات المصروفة كلها إلى المخزون.'
            : 'لم تخرج أي خامات بعد. يبقى الأمر في السجل ملغى.'}
      </p>
      <FailureAlert failure={failure} />
      {reverse ? (
        <Field
          label="تاريخ العكس"
          type="date"
          min={finished}
          max={today()}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      ) : null}
      <Field
        label={reverse ? 'سبب العكس' : 'السبب (اختياري)'}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
