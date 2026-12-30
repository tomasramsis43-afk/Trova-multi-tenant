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
import { BillDialog } from '../../../../../components/manufacturing/bill-dialog';
import { OrderDialog } from '../../../../../components/manufacturing/order-dialog';
import { PartDialog } from '../../../../../components/manufacturing/part-dialog';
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
import { tr } from '../../../../../lib/i18n';

type Asking = 'start' | 'finish' | 'part' | 'edit' | 'cancel' | 'reverse' | 'bill' | null;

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
  const parts = o.completions.length;
  const costOf = (m: OrderMaterial) =>
    m.consumed.length && m.consumed.every((c) => c.cost !== null)
      ? total(m.consumed.map((c) => c.cost!))
      : null;
  const issued = o.materials.map(costOf).filter((c): c is string => c !== null);
  const materialCost = o.materialCost ?? (issued.length ? total(issued) : null);
  const summary: [string, string | null][] = [
    [o.status === 'in_progress' ? tr('مواد خام صُرفت') : tr('المواد الخام'), materialCost],
    [
      o.subcontractor ? tr('أجر المورد المُصنِّع') : open ? tr('أجور مخططة') : tr('أجور التصنيع'),
      o.labourCost,
    ],
    [open ? tr('مصاريف مخططة') : tr('مصاريف التصنيع'), o.overheadCost],
    [tr('تكلفة الإنتاج'), o.productCost],
    [tr('تكلفة الوحدة'), o.unitCost],
  ];
  const shown = summary.filter((s): s is [string, string] => s[1] !== null);

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/manufacturing">{tr('أوامر الإنتاج')}</Link>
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
                {tr('بدء الإنتاج', undefined, 'do')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('finish')}
              >
                {tr('إنتاج وإنهاء مباشرة')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('edit')}
              >
                {tr('تعديل')}
              </button>
            </>
          ) : null}
          {o.subcontractor &&
          o.status !== 'cancelled' &&
          o.status !== 'reversed' &&
          costs &&
          access.modules.includes('purchases') &&
          can(access, 'purchases.invoices.create') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setAsking('bill')}
            >
              {tr('فاتورة المورد المُصنِّع')}
            </button>
          ) : null}
          {manage && o.status === 'in_progress' ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setAsking('part')}
            >
              {tr('إنتاج جزئي')}
            </button>
          ) : null}
          {manage && o.status === 'in_progress' ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setAsking('finish')}
            >
              {tr('إنهاء الإنتاج', undefined, 'do')}
            </button>
          ) : null}
          {manage && open && !parts ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('cancel')}
            >
              {tr('إلغاء الأمر')}
            </button>
          ) : null}
          {may('orders.reverse') && (o.status === 'done' || (open && parts > 0)) ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('reverse')}
            >
              {parts > 1 || o.status === 'in_progress' ? tr('عكس آخر إنتاج') : tr('عكس')}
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
              ? tr('عُكس بتاريخ {reversedOn}: {closeReason}', {
                  reversedOn: formatDate(o.reversedOn),
                  closeReason: o.closeReason,
                })
              : tr('سبب الإلغاء: {closeReason}', { closeReason: o.closeReason })
          }
        />
      ) : null}

      <section className="t-panel">
        <dl className="t-facts t-panel-b">
          <Fact label={tr('الكمية المطلوبة')}>
            <span className="t-num">{qty(o.plannedQty)}</span> {o.item.baseUnit}
          </Fact>
          {o.producedQty !== null ? (
            <Fact label={tr('الكمية المنتجة')}>
              <span className="t-num">{qty(o.producedQty)}</span> {o.item.baseUnit}
              {/[1-9]/.test(o.scrapQty)
                ? tr(' · تالف {scrapQty}', { scrapQty: qty(o.scrapQty) })
                : ''}
            </Fact>
          ) : null}
          <Fact label={tr('التاريخ المخطط')}>{formatDate(o.plannedDate)}</Fact>
          {o.startedOn ? <Fact label={tr('بدأ في')}>{formatDate(o.startedOn)}</Fact> : null}
          {o.finishedOn ? <Fact label={tr('انتهى في')}>{formatDate(o.finishedOn)}</Fact> : null}
          <Fact label={tr('مستودع المواد الخام')}>{o.warehouse.name}</Fact>
          <Fact label={tr('مستودع المنتج')}>{o.outputWarehouse.name}</Fact>
          {o.subcontractor ? (
            <Fact label={tr('المورد المُصنِّع')}>{o.subcontractor.nameAr}</Fact>
          ) : null}
          {o.invoices?.length ? (
            <Fact label={tr('فواتير المورد المُصنِّع')}>
              {o.invoices.map((i) => (
                <Link key={i.id} href={`/purchases/invoices?id=${i.id}`}>
                  {i.number ?? tr('مسودة')}{' '}
                </Link>
              ))}
            </Fact>
          ) : null}
          {o.notes ? <Fact label={tr('ملاحظات')}>{o.notes}</Fact> : null}
        </dl>
      </section>

      <section className="t-panel" aria-label={tr('المواد الخام')}>
        <div className="t-panel-h">
          <h2>{tr('المواد الخام')}</h2>
          {o.status === 'planned' &&
          o.materials.some((m) => /[1-9]/.test(m.short ?? '')) &&
          access.modules.includes('purchases') &&
          can(access, 'purchases.orders.create') ? (
            <Link
              href={`/purchases/orders?need=1&warehouse=${o.warehouse.id}`}
              className="t-btn t-btn-secondary t-btn-sm t-push"
            >
              {tr('اطلب الناقص')}
            </Link>
          ) : null}
        </div>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('المادة')}</th>
                <th className="n">{tr('المخطط')}</th>
                {open ? (
                  <>
                    <th className="n">{tr('المتاح')}</th>
                    <th className="n">{tr('الناقص')}</th>
                  </>
                ) : null}
                <th className="n">{tr('المستهلك')}</th>
                {costs ? <th className="n">{tr('التكلفة')}</th> : null}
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
                          {lots.map((c) => `${c.lotCode}: ${qty(c.qty)}`).join(tr('، '))}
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

      {o.steps.length ? (
        <section className="t-panel" aria-label={tr('خطوات التشغيل')}>
          <div className="t-panel-h">
            <h2>{tr('خطوات التشغيل')}</h2>
          </div>
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            {o.steps.map((s) => (
              <div key={s.no} className="t-row">
                <b>{s.name}</b>
                <span className="t-muted">{s.workCentre}</span>
                <span className="t-num t-push">
                  {tr('المخطط {a} دقيقة', { a: qty(s.plannedMinutes) })}
                  {s.actualMinutes !== null ? tr(' · الفعلي {b}', { b: qty(s.actualMinutes) }) : ''}
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {o.byProducts.length ? (
        <section className="t-panel" aria-label={tr('المنتجات الثانوية')}>
          <div className="t-panel-h">
            <h2>{tr('المنتجات الثانوية')}</h2>
          </div>
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            {o.byProducts.map((b) => (
              <div key={b.id} className="t-row">
                <b>{b.nameAr}</b>
                <span className="t-num t-push">
                  {qty(b.madeQty ?? b.plannedQty)} {b.baseUnit}
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {o.variances ? (
        <section className="t-panel" aria-label={tr('انحرافات التكلفة المعيارية')}>
          <div className="t-panel-h">
            <h2>{tr('انحرافات التكلفة المعيارية')}</h2>
            <span className="t-muted t-push">{tr('الموجب تكلفة أعلى من المعيار')}</span>
          </div>
          <div className="t-tablewrap">
            <table className="t-table">
              <tbody>
                {(
                  [
                    [tr('التكلفة المعيارية للكمية المنتجة'), o.variances.standardCost],
                    [tr('انحراف أسعار المواد'), o.variances.price],
                    [tr('انحراف كمية المواد'), o.variances.usage],
                    [tr('انحراف الأجور'), o.variances.labour],
                    [tr('انحراف التكاليف غير المباشرة'), o.variances.overhead],
                    [tr('إجمالي الانحراف'), o.variances.total],
                  ] as const
                ).map(([label, value]) => (
                  <tr key={label}>
                    <td>{label}</td>
                    <td className="n t-num">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {o.outputs.length ? (
        <section className="t-panel" aria-label={tr('المنتج التام')}>
          <div className="t-panel-h">
            <h2>{tr('المنتج التام')}</h2>
          </div>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('التشغيلة')}</th>
                  <th>{tr('الانتهاء')}</th>
                  <th className="n">{tr('الكمية')}</th>
                  {costs ? <th className="n">{tr('التكلفة')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {o.outputs.map((out, i) => (
                  <tr key={i}>
                    <td className="t-num">
                      {out.lotCode ?? ''}
                      {out.reversed ? <span className="t-badge is-warn">{tr('معكوس')}</span> : null}
                    </td>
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
        <section className="t-panel" aria-label={tr('ملخص التكلفة')}>
          <div className="t-panel-h">
            <h2>{tr('ملخص التكلفة')}</h2>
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
        <section className="t-panel" aria-label={tr('القيود')}>
          <div className="t-panel-h">
            <h2>{tr('القيود')}</h2>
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
      {asking === 'part' ? (
        <PartDialog order={o} onClose={() => setAsking(null)} onDone={done} />
      ) : null}
      {asking === 'bill' ? (
        <BillDialog order={o} onClose={() => setAsking(null)} onSaved={done} />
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
      title={reverse ? tr('عكس أمر الإنتاج') : tr('إلغاء أمر الإنتاج')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          label={reverse ? tr('تأكيد العكس') : tr('تأكيد الإلغاء')}
          onSave={() =>
            void save(async () => {
              await api(`${MFG}/orders/${order.id}/${mode}`, {
                method: 'POST',
                body: reverse
                  ? {
                      date,
                      reason: reason.trim(),
                      expectedNo: order.completions.at(-1)?.no ?? 0,
                    }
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
          ? tr('يخرج المنتج التام من المخزون وترجع المواد الخام إليه بتكلفتها، ويُرحَّل قيد عكسي.')
          : order.status === 'in_progress'
            ? tr('ترجع المواد الخام المصروفة كلها إلى المخزون.')
            : tr('لم تخرج أي مواد خام بعد. يبقى الأمر في السجل ملغى.')}
      </p>
      <FailureAlert failure={failure} />
      {reverse ? (
        <Field
          label={tr('تاريخ العكس')}
          type="date"
          min={finished}
          max={today()}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      ) : null}
      <Field
        label={reverse ? tr('سبب العكس') : tr('السبب (اختياري)')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
