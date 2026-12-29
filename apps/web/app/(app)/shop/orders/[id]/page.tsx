'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  ConfirmDialog,
  Messages,
  qtyText,
  StatusBadge,
  useAction,
  useLoad,
  useMoney,
} from '../../../../../components/sales/common';
import type { OpenInvoice } from '../../../../../components/sales/data';
import {
  PAYMENT,
  SHOP,
  statusOf,
  type OrderDetail,
} from '../../../../../components/shop-admin/data';
import { telLink, waLink } from '../../../../../components/site-admin/data';
import { TextArea } from '../../../../../components/site-admin/fields';
import { Alert, Dialog, Loading } from '../../../../../components/ui';
import { api, ApiError } from '../../../../../lib/api';
import { formatDateTime } from '../../../../../lib/format';
import { journeyOf } from '../../../../../lib/journey';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';
import { tr } from '../../../../../lib/i18n';

type Asking = 'accept' | 'deliver' | 'cancel' | null;

export default function ShopOrderPage() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const { money, currency } = useMoney();
  const order = useLoad(
    () =>
      api<OrderDetail>(`${SHOP}/orders/${id}`).catch((err: unknown) => {
        // Purchases and manufacturing have their own "order not found".
        if (err instanceof ApiError && err.code === 'ORDER_NOT_FOUND') {
          throw new ApiError(err.status, 'SHOP_ORDER_NOT_FOUND');
        }
        throw err;
      }),
    `shop-order-${id}`,
  );
  const { busy, error, notice, run } = useAction();
  const [asking, setAsking] = useState<Asking>(null);
  const [customer, setCustomer] = useState('');
  const [reason, setReason] = useState('');
  const router = useRouter();
  // An online shop collects from the order itself: is its invoice still owed?
  const online = journeyOf(access.company.sector)?.kind === 'online';
  const bill = order.data?.invoice;
  const buyer = order.data?.customer?.id;
  const owed = useLoad(
    () =>
      online && bill?.status === 'posted' && buyer && can(access, 'sales.receipts.create')
        ? api<OpenInvoice[]>(`/v1/sales/receipts/open-invoices?customerId=${buyer}`).then(
            (all) => ({
              id: bill.id,
              open: all.some((i) => i.id === bill.id),
            }),
          )
        : Promise.resolve(null),
    `owed-${bill?.id}-${bill?.status}`,
  );

  const o = order.data;
  if (!o) return order.error ? <Alert tone="bad" title={order.error} /> : <Loading />;

  const sales = access.modules.includes('sales');
  const manage = can(access, 'shop.orders.manage');
  const mayOpenSales = sales && can(access, 'sales.invoices.view');
  const invoiced = Boolean(o.invoice && o.invoice.status !== 'rejected');
  const mayInvoice =
    manage &&
    sales &&
    can(access, 'sales.invoices.create') &&
    // An order invoiced in parts stays confirmed until nothing is left.
    (!invoiced || o.salesOrder?.status === 'confirmed') &&
    ['accepted', 'shipped', 'delivered'].includes(o.status) &&
    ['confirmed', 'converted'].includes(o.salesOrder?.status ?? '');
  const short = ['new', 'accepted'].includes(o.status) ? o.lines.filter((l) => l.short) : [];
  const status = statusOf(o.status, o.deliveryKind);
  const pickup = o.deliveryKind === 'pickup';
  const matches = o.matches ?? [];
  const anyGross = o.lines.some((l) => l.grossUnitPrice != null);
  /** The coupon's line, worded by the terms its figure is in. */
  const couponText = () => {
    const values = { code: o.couponCode!, amount: money(o.discount) };
    if (o.discountTax === 'inside') {
      return tr('الكوبون {code}: خصم {amount} شامل الضريبة ·', values);
    }
    if (o.discountTax === 'mixed') return tr('الكوبون {code}: خصم {amount} ·', values);
    return tr('الكوبون {code}: خصم {amount} قبل الضريبة ·', values);
  };

  const paid = bill?.status === 'posted' && owed.data?.id === bill.id && !owed.data.open;
  const mayCollect =
    online &&
    manage &&
    sales &&
    can(access, 'sales.receipts.create') &&
    ['accepted', 'shipped', 'delivered'].includes(o.status) &&
    Boolean(o.customer) &&
    (invoiced
      ? bill?.status === 'posted'
        ? owed.data?.id === bill.id && owed.data.open
        : bill?.status === 'draft' && can(access, 'sales.invoices.post')
      : mayInvoice && can(access, 'sales.invoices.post'));

  /** Invoice, post, then the receipt with its amount filled in: each step only if still needed. */
  async function collect() {
    let target: string | null = null;
    await act(async () => {
      let id = invoiced ? o!.invoice!.id : null;
      let status = invoiced ? o!.invoice!.status : 'draft';
      if (!id) id = ((await post('invoice')) as { invoiceId: string }).invoiceId;
      if (status === 'draft') {
        status = (
          await api<{ status: string }>(`/v1/sales/invoices/${id}/post`, {
            method: 'POST',
            body: {},
          })
        ).status;
      }
      if (status !== 'posted') return tr('الفاتورة بانتظار الموافقة');
      const bank = o!.paymentMethod === 'bank_transfer' ? '&bank=1' : '';
      target = `/sales/receipts/new?customer=${o!.customer!.id}&invoice=${id}${bank}`;
    });
    if (target) router.push(target);
  }

  async function act(fn: () => Promise<string | void>) {
    if (await run(fn)) setAsking(null);
    order.reload();
  }
  const post = (path: string, body: object = {}) =>
    api<unknown>(`${SHOP}/orders/${o!.id}/${path}`, { method: 'POST', body });

  const timeline: [string, string | null][] = [
    [tr('وصل الطلب'), o.createdAt],
    [tr('قُبل'), o.acceptedAt],
    [pickup ? tr('صار جاهزًا للاستلام') : tr('شُحن'), o.shippedAt],
    [tr('سُلّم'), o.deliveredAt],
    [tr('أُلغي'), o.cancelledAt],
  ];
  const back = (
    <button type="button" className="t-btn t-btn-ghost" onClick={() => setAsking(null)}>
      {tr('تراجع')}
    </button>
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            {tr('طلب {number}', { number: o.number })}{' '}
            <span className={`t-badge ${status.tone}`}>{tr(status.text)}</span>
          </h1>
          <p>
            <Link href="/shop">{tr('طلبات المتجر')}</Link>
          </p>
        </div>
        <div className="t-actions">
          {manage && o.status === 'new' ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => {
                setCustomer(matches[0]?.id ?? '');
                setAsking('accept');
              }}
            >
              {tr('قبول الطلب')}
            </button>
          ) : null}
          {mayCollect ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => void collect()}
            >
              {tr('تحصيل المبلغ')}
            </button>
          ) : null}
          {paid ? <span className="t-badge is-ok">{tr('لا مبلغ متبقٍ')}</span> : null}
          {mayInvoice && !mayCollect ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await post('invoice');
                  return tr('أُنشئت الفاتورة.');
                })
              }
            >
              {tr('إنشاء فاتورة')}
            </button>
          ) : null}
          {o.status === 'delivered' &&
          bill?.status === 'posted' &&
          sales &&
          can(access, 'sales.invoices.create') ? (
            <Link
              className="t-btn t-btn-secondary"
              href={`/sales/credit-notes/new?invoice=${bill.id}`}
            >
              {tr('مرتجع')}
            </Link>
          ) : null}
          {manage && o.status === 'accepted' ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await post('ship');
                })
              }
            >
              {pickup ? tr('جاهز للاستلام') : tr('تم الشحن', undefined, 'do')}
            </button>
          ) : null}
          {manage && (o.status === 'accepted' || o.status === 'shipped') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() => setAsking('deliver')}
            >
              {tr('تم التسليم', undefined, 'do')}
            </button>
          ) : null}
          {manage && ['new', 'accepted', 'shipped'].includes(o.status) ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('cancel')}
            >
              {tr('إلغاء الطلب', undefined, 'shop')}
            </button>
          ) : null}
        </div>
      </div>
      <Messages error={order.error ?? (asking ? null : error)} notice={notice} />
      {short.length ? (
        <Alert tone="warn" title={tr('الكمية لا تكفي')}>
          {tr('المتاح{value} أقل من المطلوب: {value2}.', {
            value: o.warehouse ? tr(' في {nameAr}', { nameAr: o.warehouse.nameAr }) : '',
            value2: short.map((l) => l.name).join(tr('، ')),
          })}
        </Alert>
      ) : null}
      <div className="web-cols">
        <div className="web-side">
          <section className="t-panel" aria-label={tr('أصناف الطلب')}>
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الصنف')}</th>
                    <th className="n">{tr('الكمية')}</th>
                    <th className="n">{anyGross ? tr('سعر الوحدة') : tr('السعر قبل الضريبة')}</th>
                    <th className="n">{tr('الضريبة')}</th>
                    <th className="n">{tr('الصافي')}</th>
                    <th className="n">{tr('المتاح')}</th>
                  </tr>
                </thead>
                <tbody>
                  {o.lines.map((l, i) => (
                    <tr
                      key={`${l.itemId}-${i}`}
                      className={short.includes(l) ? 'web-short' : undefined}
                    >
                      <td className="c-wide">
                        {l.name}{' '}
                        {short.includes(l) ? (
                          <span className="t-badge is-warn">{tr('ناقص')}</span>
                        ) : null}
                      </td>
                      <td data-label={tr('الكمية')} className="n t-num">
                        {qtyText(String(l.qty))}
                      </td>
                      <td data-label={tr('سعر الوحدة')} className="n t-num">
                        {money(l.grossUnitPrice ?? l.unitPrice)}
                        {anyGross ? (
                          <span className="t-sub">
                            {l.grossUnitPrice != null ? tr('شامل الضريبة') : tr('قبل الضريبة')}
                          </span>
                        ) : null}
                      </td>
                      <td data-label={tr('الضريبة')} className="n t-num">
                        {money(l.tax)}
                      </td>
                      <td data-label={tr('الصافي')} className="n t-num">
                        {money(l.net)}
                      </td>
                      <td data-label={tr('المتاح')} className="n t-num">
                        {l.available === null ? '' : qtyText(String(l.available))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="t-panel-b">
              <span>
                {o.couponCode ? couponText() : ''} {tr('الصافي:')}{' '}
                <b className="t-num">{money(o.netTotal)}</b> {tr('· الضريبة:')}{' '}
                <b className="t-num">{money(o.taxTotal)}</b>
              </span>
              <span>
                {tr('الإجمالي:')} <b className="t-num">{money(o.total)}</b> {currency}
              </span>
            </div>
          </section>
          <section className="t-panel" aria-labelledby="order-track">
            <div className="t-panel-h">
              <h2 id="order-track">{tr('سير الطلب')}</h2>
            </div>
            <ol className="t-list">
              {timeline
                .filter(([, at]) => at)
                .map(([label, at]) => (
                  <li key={label} className="t-list-row web-row">
                    <span className="web-main">{label}</span>
                    <span className="t-num t-muted">{formatDateTime(at)}</span>
                  </li>
                ))}
            </ol>
            {o.cancelReason ? (
              <div className="t-panel-b">
                {tr('سبب الإلغاء: {closeReason}', { closeReason: o.cancelReason })}
              </div>
            ) : null}
          </section>
        </div>
        <div className="web-side">
          <section className="t-panel" aria-labelledby="order-buyer">
            <div className="t-panel-h">
              <h2 id="order-buyer">{tr('العميل')}</h2>
            </div>
            <div className="t-panel-b">
              <b>{o.customerName}</b>
              <span className="web-url">{o.phone}</span>
              <div className="t-row">
                <a className="t-btn t-btn-secondary" href={telLink(o.phone)}>
                  {tr('اتصال')}
                </a>
                <a
                  className="t-btn t-btn-secondary"
                  href={waLink(o.phone, access.company.countryCode)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {tr('واتساب')}
                </a>
              </div>
              {o.email ? <span className="web-url">{o.email}</span> : null}
              {o.city || o.address ? (
                <span>{[o.city, o.address].filter(Boolean).join(tr('، '))}</span>
              ) : null}
              {o.notes ? (
                <span className="web-pre">{tr('ملاحظات: {notes}', { notes: o.notes })}</span>
              ) : null}
              {o.customer ? (
                <span>
                  {tr('سجل العميل:')} {o.customer.code} {o.customer.nameAr}
                </span>
              ) : null}
            </div>
          </section>
          <section className="t-panel" aria-labelledby="order-docs">
            <div className="t-panel-h">
              <h2 id="order-docs">{tr('التنفيذ')}</h2>
            </div>
            <div className="t-panel-b">
              <span>{tr('طريقة التوصيل: {name}', { name: o.deliveryName })}</span>
              <span>{tr('الدفع: {name}', { name: tr(PAYMENT[o.paymentMethod]) })}</span>
              {o.warehouse ? (
                <span>{tr('المستودع: {name}', { name: o.warehouse.nameAr })}</span>
              ) : null}
              {o.salesOrder ? (
                <span>
                  {mayOpenSales ? (
                    <Link href={`/sales/orders/${o.salesOrder.id}?kind=order`}>
                      {tr('أمر البيع {value}', { value: o.salesOrder.number ?? '' })}
                    </Link>
                  ) : (
                    tr('أمر البيع {value}', { value: o.salesOrder.number ?? '' })
                  )}{' '}
                  <StatusBadge status={o.salesOrder.status} />
                </span>
              ) : null}
              {o.invoice ? (
                <span>
                  {mayOpenSales ? (
                    <Link href={`/sales/invoices/${o.invoice.id}`}>
                      {tr('الفاتورة {value}', { value: o.invoice.number ?? '' })}
                    </Link>
                  ) : (
                    tr('الفاتورة {value}', { value: o.invoice.number ?? '' })
                  )}{' '}
                  <StatusBadge status={o.invoice.status} />
                </span>
              ) : null}
            </div>
          </section>
        </div>
      </div>
      {asking === 'accept' ? (
        <Dialog
          title={tr('قبول طلب {number}', { number: o.number })}
          onClose={() => setAsking(null)}
          footer={
            <>
              {back}
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await post('accept', { customerId: customer || null });
                    return tr('قُبل الطلب وأُنشئ أمر البيع.');
                  })
                }
              >
                {tr('تأكيد القبول')}
              </button>
            </>
          }
        >
          <Messages error={error} />
          <p style={{ margin: 0 }}>{tr('سيُنشأ أمر بيع بأسعار الطلب.')}</p>
          <fieldset className="web-card">
            <legend>{tr('سجل العميل')}</legend>
            {matches.map((m) => (
              <label key={m.id} className="t-check web-check-row">
                <input
                  type="radio"
                  name="customer"
                  checked={customer === m.id}
                  onChange={() => setCustomer(m.id)}
                />
                <span>
                  {m.code} {m.nameAr} <span className="web-url">{m.phone}</span>
                </span>
              </label>
            ))}
            <label className="t-check web-check-row">
              <input
                type="radio"
                name="customer"
                checked={customer === ''}
                onChange={() => setCustomer('')}
              />
              <span>{tr('إنشاء عميل جديد من بيانات الطلب')}</span>
            </label>
          </fieldset>
        </Dialog>
      ) : null}
      {asking === 'deliver' ? (
        <ConfirmDialog
          title={tr('تأكيد التسليم')}
          confirm={tr('سُلّم الطلب')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void act(async () => {
              await post('deliver');
            })
          }
        >
          {error ?? tr('وصل الطلب إلى العميل. لا يمكن إلغاؤه بعد ذلك.')}
        </ConfirmDialog>
      ) : null}
      {asking === 'cancel' ? (
        <Dialog
          title={tr('إلغاء طلب {number}', { number: o.number })}
          onClose={() => setAsking(null)}
          footer={
            <>
              {back}
              <button
                type="button"
                className="t-btn t-btn-danger"
                disabled={busy || !reason.trim()}
                onClick={() =>
                  void act(async () => {
                    await post('cancel', { reason: reason.trim() });
                    return tr('أُلغي الطلب.');
                  })
                }
              >
                {tr('تأكيد الإلغاء')}
              </button>
            </>
          }
        >
          <Messages error={error} />
          <TextArea
            label={tr('سبب الإلغاء')}
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Dialog>
      ) : null}
    </>
  );
}
