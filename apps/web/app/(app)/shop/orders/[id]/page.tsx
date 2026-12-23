'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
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
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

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

  async function act(fn: () => Promise<string | void>) {
    if (await run(fn)) setAsking(null);
    order.reload();
  }
  const post = (path: string, body: object = {}) =>
    api<unknown>(`${SHOP}/orders/${o!.id}/${path}`, { method: 'POST', body });

  const timeline: [string, string | null][] = [
    ['وصل الطلب', o.createdAt],
    ['قُبل', o.acceptedAt],
    [pickup ? 'صار جاهزًا للاستلام' : 'شُحن', o.shippedAt],
    ['سُلّم', o.deliveredAt],
    ['أُلغي', o.cancelledAt],
  ];
  const back = (
    <button type="button" className="t-btn t-btn-ghost" onClick={() => setAsking(null)}>
      تراجع
    </button>
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            طلب {o.number} <span className={`t-badge ${status.tone}`}>{status.text}</span>
          </h1>
          <p>
            <Link href="/shop">طلبات المتجر</Link>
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
              قبول الطلب
            </button>
          ) : null}
          {mayInvoice ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await post('invoice');
                  return 'أُنشئت الفاتورة.';
                })
              }
            >
              إنشاء فاتورة
            </button>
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
              {pickup ? 'جاهز للاستلام' : 'تم الشحن'}
            </button>
          ) : null}
          {manage && (o.status === 'accepted' || o.status === 'shipped') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() => setAsking('deliver')}
            >
              تم التسليم
            </button>
          ) : null}
          {manage && ['new', 'accepted', 'shipped'].includes(o.status) ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('cancel')}
            >
              إلغاء الطلب
            </button>
          ) : null}
        </div>
      </div>
      <Messages error={order.error ?? (asking ? null : error)} notice={notice} />
      {short.length ? (
        <Alert tone="warn" title="الكمية لا تكفي">
          {`المتاح${o.warehouse ? ` في ${o.warehouse.nameAr}` : ''} أقل من المطلوب: ${short.map((l) => l.name).join('، ')}.`}
        </Alert>
      ) : null}
      <div className="web-cols">
        <div className="web-side">
          <section className="t-panel" aria-label="أصناف الطلب">
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>الصنف</th>
                    <th className="n">الكمية</th>
                    <th className="n">السعر قبل الضريبة</th>
                    <th className="n">الضريبة</th>
                    <th className="n">الصافي</th>
                    <th className="n">المتاح</th>
                  </tr>
                </thead>
                <tbody>
                  {o.lines.map((l, i) => (
                    <tr
                      key={`${l.itemId}-${i}`}
                      className={short.includes(l) ? 'web-short' : undefined}
                    >
                      <td>
                        {l.name}{' '}
                        {short.includes(l) ? <span className="t-badge is-warn">ناقص</span> : null}
                      </td>
                      <td className="n t-num">{qtyText(String(l.qty))}</td>
                      <td className="n t-num">{money(l.unitPrice)}</td>
                      <td className="n t-num">{money(l.tax)}</td>
                      <td className="n t-num">{money(l.net)}</td>
                      <td className="n t-num">
                        {l.available === null ? '' : qtyText(String(l.available))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="t-panel-b">
              <span>
                الصافي: <b className="t-num">{money(o.netTotal)}</b> · الضريبة:{' '}
                <b className="t-num">{money(o.taxTotal)}</b>
              </span>
              <span>
                الإجمالي: <b className="t-num">{money(o.total)}</b> {currency}
              </span>
            </div>
          </section>
          <section className="t-panel" aria-labelledby="order-track">
            <div className="t-panel-h">
              <h2 id="order-track">سير الطلب</h2>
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
            {o.cancelReason ? <div className="t-panel-b">سبب الإلغاء: {o.cancelReason}</div> : null}
          </section>
        </div>
        <div className="web-side">
          <section className="t-panel" aria-labelledby="order-buyer">
            <div className="t-panel-h">
              <h2 id="order-buyer">العميل</h2>
            </div>
            <div className="t-panel-b">
              <b>{o.customerName}</b>
              <span className="web-url">{o.phone}</span>
              <div className="t-row">
                <a className="t-btn t-btn-secondary" href={telLink(o.phone)}>
                  اتصال
                </a>
                <a
                  className="t-btn t-btn-secondary"
                  href={waLink(o.phone, access.company.countryCode)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  واتساب
                </a>
              </div>
              {o.email ? <span className="web-url">{o.email}</span> : null}
              {o.city || o.address ? (
                <span>{[o.city, o.address].filter(Boolean).join('، ')}</span>
              ) : null}
              {o.notes ? <span className="web-pre">ملاحظات: {o.notes}</span> : null}
              {o.customer ? (
                <span>
                  سجل العميل: {o.customer.code} {o.customer.nameAr}
                </span>
              ) : null}
            </div>
          </section>
          <section className="t-panel" aria-labelledby="order-docs">
            <div className="t-panel-h">
              <h2 id="order-docs">التنفيذ</h2>
            </div>
            <div className="t-panel-b">
              <span>طريقة التوصيل: {o.deliveryName}</span>
              <span>الدفع: {PAYMENT[o.paymentMethod]}</span>
              {o.warehouse ? <span>المستودع: {o.warehouse.nameAr}</span> : null}
              {o.salesOrder ? (
                <span>
                  {mayOpenSales ? (
                    <Link href={`/sales/orders/${o.salesOrder.id}?kind=order`}>
                      أمر البيع {o.salesOrder.number}
                    </Link>
                  ) : (
                    `أمر البيع ${o.salesOrder.number ?? ''}`
                  )}{' '}
                  <StatusBadge status={o.salesOrder.status} />
                </span>
              ) : null}
              {o.invoice ? (
                <span>
                  {mayOpenSales ? (
                    <Link href={`/sales/invoices/${o.invoice.id}`}>
                      الفاتورة {o.invoice.number}
                    </Link>
                  ) : (
                    `الفاتورة ${o.invoice.number ?? ''}`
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
          title={`قبول طلب ${o.number}`}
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
                    return 'قُبل الطلب وأُنشئ أمر البيع.';
                  })
                }
              >
                تأكيد القبول
              </button>
            </>
          }
        >
          <Messages error={error} />
          <p style={{ margin: 0 }}>سيُنشأ أمر بيع بأسعار الطلب.</p>
          <fieldset className="web-card">
            <legend>سجل العميل</legend>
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
              <span>إنشاء عميل جديد من بيانات الطلب</span>
            </label>
          </fieldset>
        </Dialog>
      ) : null}
      {asking === 'deliver' ? (
        <ConfirmDialog
          title="تأكيد التسليم"
          confirm="سُلّم الطلب"
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void act(async () => {
              await post('deliver');
            })
          }
        >
          {error ?? 'وصل الطلب إلى العميل. لا يمكن إلغاؤه بعد ذلك.'}
        </ConfirmDialog>
      ) : null}
      {asking === 'cancel' ? (
        <Dialog
          title={`إلغاء طلب ${o.number}`}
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
                    return 'أُلغي الطلب.';
                  })
                }
              >
                تأكيد الإلغاء
              </button>
            </>
          }
        >
          <Messages error={error} />
          <TextArea
            label="سبب الإلغاء"
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Dialog>
      ) : null}
    </>
  );
}
