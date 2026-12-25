'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { visitorError } from '../../lib/storefront/errors';
import { moneyText } from '../../lib/storefront/money';
import { publicPath } from '../../lib/storefront/safe';
import { discountNote, type TrackedOrder } from '../../lib/storefront/types';
import { Icon } from './icons';

const REFRESH_MS = 30_000;

export function OrderView({ slug, orderKey }: { slug: string; orderKey: string }) {
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setOrder(await api<TrackedOrder>(`${publicPath(slug)}/orders/${orderKey}`));
      setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && e.code !== 'SHOP_CLOSED') setMissing(true);
      else setError(visitorError(e));
    }
  }, [slug, orderKey]);

  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  if (missing) return <p className="st-empty">لم نجد هذا الطلب. تأكد من الرابط.</p>;
  if (!order) {
    return error ? (
      <div className="st-empty">
        <p role="alert">{error}</p>
        <button type="button" className="st-btn st-btn-fill" onClick={load}>
          إعادة المحاولة
        </button>
      </div>
    ) : (
      <p className="st-empty" role="status">
        جارٍ تحميل الطلب
      </p>
    );
  }

  const pickup = order.deliveryKind === 'pickup';
  const steps = [
    'استلمنا طلبك',
    'تم تأكيد الطلب',
    pickup ? 'جاهز للاستلام' : 'في الطريق إليك',
    pickup ? 'تم الاستلام' : 'تم التسليم',
  ];
  const at = ['new', 'accepted', 'shipped', 'delivered'].indexOf(order.status);

  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="st-order">
      <div>
        <h1 className="st-h1">طلب رقم {order.number}</h1>
        <p className="st-muted">{formatDateTime(order.createdAt)}</p>
      </div>
      {order.status === 'cancelled' ? (
        <p className="st-alert" role="status">
          أُلغي هذا الطلب. تواصل معنا إن كان لديك سؤال.
        </p>
      ) : (
        <ol className="st-steps" aria-label="حالة الطلب">
          {steps.map((s, i) => (
            <li
              key={s}
              data-done={i <= at || undefined}
              aria-current={i === at ? 'step' : undefined}
            >
              <span className="st-step-dot">{i <= at && <Icon name="check" />}</span>
              {s}
            </li>
          ))}
        </ol>
      )}
      <div className="st-keep">
        <p>احتفظ برابط هذه الصفحة لمتابعة طلبك، فهو الطريقة الوحيدة للرجوع إليها.</p>
        <button type="button" className="st-btn st-btn-line" onClick={copy}>
          {copied ? 'نُسخ الرابط' : 'نسخ الرابط'}
        </button>
      </div>
      {order.bankDetails && (
        <section className="st-bank">
          <h2 className="st-h2">بيانات التحويل البنكي</h2>
          <p className="st-text">{order.bankDetails}</p>
          <p>
            حوّل <b>{moneyText(order.total, order.currency)}</b> واكتب رقم الطلب {order.number} في
            وصف التحويل.
          </p>
        </section>
      )}
      <section>
        <h2 className="st-h2">تفاصيل الطلب</h2>
        <ul className="st-summary">
          {order.lines.map((l, i) => (
            <li key={i}>
              <span>
                {l.name} <small className="st-muted">× {String(l.qty)}</small>
              </span>
              <span>{moneyText(l.fullTotal ?? l.total, order.currency)}</span>
            </li>
          ))}
          {order.couponCode && (
            <li>
              <span>
                خصم الكوبون {order.couponCode}
                {order.couponOff ? '' : discountNote(order.discountTax)}
              </span>
              <span>
                {order.couponOff && <bdi dir="ltr">− </bdi>}
                {moneyText(order.couponOff ?? order.discount, order.currency)}
              </span>
            </li>
          )}
          <li className="st-summary-total">
            <span>الإجمالي شامل الضريبة</span>
            <span>{moneyText(order.total, order.currency)}</span>
          </li>
        </ul>
        <p className="st-muted">
          الاستلام: {order.deliveryName}. الدفع:{' '}
          {order.paymentMethod === 'cod' ? 'عند الاستلام' : 'تحويل بنكي'}.
        </p>
      </section>
      {error && (
        <p className="st-alert" role="alert">
          تعذر تحديث الحالة. {error}
        </p>
      )}
    </div>
  );
}
