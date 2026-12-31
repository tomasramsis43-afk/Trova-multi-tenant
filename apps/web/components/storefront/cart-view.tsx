'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import {
  attemptKey,
  clearCart,
  endAttempt,
  MAX_QTY,
  removeFromCart,
  setQty,
  useCart,
  type CartLine,
} from '../../lib/storefront/cart';
import { visitorError } from '../../lib/storefront/errors';
import { moneyText } from '../../lib/storefront/money';
import { imageUrl, PHONE, publicPath, westernDigits } from '../../lib/storefront/safe';
import {
  discountNote,
  type Checkout,
  type Quote,
  type QuoteLine,
} from '../../lib/storefront/types';
import { Field, Honeypot } from './field';
import { Photo } from './product-card';
import { QtyStepper } from './qty';
import { ClosedShop } from './states';

type Payment = 'cod' | 'bank_transfer';

export function CartView({ slug }: { slug: string }) {
  const router = useRouter();
  const lines = useCart(slug);
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [closed, setClosed] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [quoteError, setQuoteError] = useState('');
  const [quoting, setQuoting] = useState(false);
  const [version, setVersion] = useState(0);
  const [methodId, setMethodId] = useState('');
  const [payment, setPayment] = useState<Payment | ''>('');
  const [coupon, setCoupon] = useState('');
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [repriced, setRepriced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState(false);
  const sending = useRef(false);

  const fail = useCallback((e: unknown, show: (m: string) => void) => {
    if (e instanceof ApiError && e.code === 'SHOP_CLOSED') setClosed(true);
    else show(visitorError(e));
  }, []);

  const loadCheckout = useCallback(async () => {
    setLoadError('');
    try {
      const c = await api<Checkout>(`${publicPath(slug)}/checkout`);
      setCheckout(c);
      setMethodId((id) => (c.methods.some((m) => m.id === id) ? id : (c.methods[0]?.id ?? '')));
      setPayment((p) => {
        const on = [c.cod && 'cod', c.bankTransfer && 'bank_transfer'].filter(Boolean) as Payment[];
        return p && on.includes(p) ? p : (on[0] ?? '');
      });
    } catch (e) {
      fail(e, setLoadError);
    }
  }, [slug, fail]);

  useEffect(() => {
    void loadCheckout();
  }, [loadCheckout]);

  const wanted = lines ? JSON.stringify(lines) : '';
  useEffect(() => {
    const items = wanted ? (JSON.parse(wanted) as CartLine[]) : [];
    if (!items.length || !checkout) return;
    let stale = false;
    setQuoting(true);
    setQuoteError('');
    api<Quote>(`${publicPath(slug)}/cart`, {
      method: 'POST',
      body: {
        lines: items,
        ...(methodId ? { deliveryMethodId: methodId } : {}),
        ...(coupon ? { coupon } : {}),
      },
    })
      .then((q) => !stale && setQuote(q))
      .catch((e) => {
        if (stale) return;
        setQuote(null);
        // Too many wrong codes: the basket is still priced, without one.
        if (coupon && e instanceof ApiError && e.status === 429) {
          setCoupon('');
          setError(visitorError(e));
          return;
        }
        if (e instanceof ApiError && e.code === 'DELIVERY_METHOD_NOT_FOUND') void loadCheckout();
        fail(e, setQuoteError);
      })
      .finally(() => !stale && setQuoting(false));
    return () => {
      stale = true;
    };
  }, [slug, wanted, methodId, coupon, checkout, version, fail, loadCheckout]);

  if (closed) return <ClosedShop slug={slug} />;
  if (placed) {
    return (
      <p className="st-done" role="status">
        استلمنا طلبك، نفتح صفحة المتابعة.
      </p>
    );
  }
  if (lines && lines.length === 0) {
    return (
      <div className="st-empty">
        <p>سلتك فارغة.</p>
        <Link className="st-btn st-btn-fill" href={`/s/${slug}/products`}>
          تصفح المنتجات
        </Link>
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="st-empty">
        <p role="alert">{loadError}</p>
        <button type="button" className="st-btn st-btn-fill" onClick={loadCheckout}>
          إعادة المحاولة
        </button>
      </div>
    );
  }
  if (!lines || !checkout) {
    return (
      <p className="st-empty" role="status">
        جارٍ تجهيز السلة
      </p>
    );
  }

  const currency = checkout.currency;
  const method = checkout.methods.find((m) => m.id === methodId);
  const byId = new Map(quote?.lines.map((l) => [l.productId, l]));
  const hasProblem = lines.some((l) => byId.get(l.productId)?.problem);
  const unpriced = lines.some((l) => !byId.has(l.productId));
  const blocked =
    !quote || quoting || unpriced || hasProblem || quote.belowMinimum || !method || !payment;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending.current || blocked || !quote || !method || !lines) return;
    const data = new FormData(e.currentTarget);
    const get = (k: string) => String(data.get(k) ?? '').trim();
    const name = get('name');
    const phone = westernDigits(get('phone'));
    const email = get('email');
    const delivery = method.kind === 'delivery';
    const found: Record<string, string> = {};
    if (name.length < 2) found.name = 'اكتب اسمك.';
    if (!PHONE.test(phone)) found.phone = 'اكتب رقم جوال صحيحًا.';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) found.email = 'البريد غير صحيح.';
    if (delivery && !get('city')) found.city = 'اكتب المدينة.';
    if (delivery && !get('address')) found.address = 'اكتب العنوان.';
    setErrors(found);
    setError('');
    if (Object.keys(found).length) {
      const form = e.currentTarget;
      requestAnimationFrame(() =>
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    sending.current = true;
    setBusy(true);
    const key = attemptKey(slug);
    try {
      await api(`${publicPath(slug)}/orders`, {
        method: 'POST',
        body: {
          key,
          lines,
          deliveryMethodId: method.id,
          ...(coupon && !quote.couponProblem ? { coupon } : {}),
          paymentMethod: payment,
          name,
          phone,
          email: email || null,
          city: delivery ? get('city') : null,
          address: delivery ? get('address') : null,
          notes: get('notes') || null,
          expectedTotal: quote.total,
          ...(get('website') ? { website: get('website') } : {}),
        },
      });
      setPlaced(true);
      endAttempt(slug);
      clearCart(slug);
      router.push(`/s/${slug}/orders/${key}`);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      if (code === 'PRICE_CHANGED' || code === 'CART_CHANGED') {
        setRepriced(code === 'PRICE_CHANGED');
        setQuote(null);
        setVersion((v) => v + 1);
      }
      if (code === 'COUPON_NOT_USABLE' || code === 'BELOW_MINIMUM') setVersion((v) => v + 1);
      if (
        [
          'PAYMENT_METHOD_OFF',
          'DELIVERY_METHOD_NOT_FOUND',
          'DELIVERY_UNAVAILABLE',
          'VALIDATION_FAILED',
        ].includes(code)
      ) {
        void loadCheckout();
      }
      fail(err, setError);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="st-checkout">
      <section aria-labelledby="st-cart-title">
        <h2 className="st-h2" id="st-cart-title">
          المنتجات
        </h2>
        {quoteError && (
          <div className="st-alert" role="alert">
            <p>{quoteError}</p>
            <button
              type="button"
              className="st-btn st-btn-line"
              onClick={() => setVersion((v) => v + 1)}
            >
              إعادة المحاولة
            </button>
          </div>
        )}
        <ul className="st-lines">
          {lines.map((line) => (
            <Line
              key={line.productId}
              slug={slug}
              line={line}
              priced={byId.get(line.productId)}
              currency={currency}
            />
          ))}
        </ul>
      </section>

      <form className="st-form" onSubmit={submit} noValidate>
        <fieldset>
          <legend>طريقة الاستلام</legend>
          {checkout.methods.map((m) => (
            <label key={m.id} className="st-choice">
              <input
                type="radio"
                name="method"
                checked={m.id === methodId}
                onChange={() => setMethodId(m.id)}
              />
              <span>
                <b>{m.name}</b>
                {m.note && <small>{m.note}</small>}
                {m.freeOver && (
                  <small>مجاني للطلبات من {moneyText(m.freeOver, currency)} فأكثر</small>
                )}
              </span>
              <span>
                {/^0*(\.0*)?$/.test(m.feeWithTax) ? 'مجانًا' : moneyText(m.feeWithTax, currency)}
              </span>
            </label>
          ))}
        </fieldset>

        <fieldset>
          <legend>بياناتك</legend>
          <Field label="الاسم" error={errors.name}>
            {(p) => <input {...p} name="name" autoComplete="name" maxLength={120} />}
          </Field>
          <Field label="رقم الجوال" error={errors.phone}>
            {(p) => <input {...p} name="phone" type="tel" autoComplete="tel" maxLength={20} />}
          </Field>
          {method?.kind === 'delivery' && (
            <>
              <Field label="المدينة" error={errors.city}>
                {(p) => <input {...p} name="city" autoComplete="address-level2" maxLength={80} />}
              </Field>
              <Field label="العنوان" error={errors.address}>
                {(p) => (
                  <textarea
                    {...p}
                    name="address"
                    rows={2}
                    autoComplete="street-address"
                    maxLength={300}
                  />
                )}
              </Field>
            </>
          )}
          <Field label="البريد الإلكتروني" optional error={errors.email}>
            {(p) => <input {...p} name="email" type="email" autoComplete="email" maxLength={200} />}
          </Field>
          <Field label="ملاحظات على الطلب" optional>
            {(p) => <textarea {...p} name="notes" rows={2} maxLength={500} />}
          </Field>
        </fieldset>

        <fieldset>
          <legend>الدفع</legend>
          {checkout.cod && (
            <label className="st-choice">
              <input
                type="radio"
                name="payment"
                checked={payment === 'cod'}
                onChange={() => setPayment('cod')}
              />
              <span>
                <b>الدفع عند الاستلام</b>
              </span>
            </label>
          )}
          {checkout.bankTransfer && (
            <label className="st-choice">
              <input
                type="radio"
                name="payment"
                checked={payment === 'bank_transfer'}
                onChange={() => setPayment('bank_transfer')}
              />
              <span>
                <b>تحويل بنكي</b>
                <small>تظهر بيانات الحساب في صفحة الطلب بعد تأكيده</small>
              </span>
            </label>
          )}
        </fieldset>

        <Field label="كوبون الخصم" optional>
          {(p) => (
            <span className="st-buy-row">
              <input
                {...p}
                value={typed}
                maxLength={40}
                dir="ltr"
                onChange={(e) => setTyped(e.target.value)}
              />
              <button
                type="button"
                className="st-btn st-btn-line"
                onClick={() => setCoupon(typed.trim())}
              >
                تطبيق
              </button>
            </span>
          )}
        </Field>
        {quote?.couponProblem && (
          <p className="st-alert" role="alert">
            {quote.couponProblem === 'EXPIRED'
              ? 'انتهت صلاحية الكوبون.'
              : quote.couponProblem === 'USED_UP'
                ? 'استُنفد هذا الكوبون.'
                : 'الكوبون غير صحيح.'}
          </p>
        )}
        {quote && (
          <dl className="st-totals" aria-live="polite">
            <div>
              <dt>المنتجات</dt>
              <dd>{moneyText(quote.fullGoods ?? quote.goods, currency)}</dd>
            </div>
            {/[1-9]/.test(quote.discount ?? '') && (
              <div>
                <dt>خصم الكوبون{quote.couponOff ? '' : discountNote(quote.discountTax)}</dt>
                <dd>
                  {quote.couponOff && <bdi dir="ltr">− </bdi>}
                  {moneyText(quote.couponOff ?? quote.discount, currency)}
                </dd>
              </div>
            )}
            {method?.kind === 'delivery' && (
              <div>
                <dt>التوصيل</dt>
                <dd>{moneyText(quote.delivery, currency)}</dd>
              </div>
            )}
            <div className="st-totals-main">
              <dt>الإجمالي</dt>
              <dd data-testid="total">{moneyText(quote.total, currency)}</dd>
            </div>
            <div className="st-muted">
              <dt>شامل ضريبة قدرها</dt>
              <dd>{moneyText(quote.tax, currency)}</dd>
            </div>
          </dl>
        )}
        {checkout.note && <p className="st-text st-muted">{checkout.note}</p>}
        {quote?.belowMinimum && checkout.minOrder && (
          <p className="st-alert" role="alert">
            الحد الأدنى للطلب {moneyText(checkout.minOrder, currency)} من المنتجات. أضف منتجات
            لإتمام الطلب.{' '}
            <Link className="st-link" href={`/s/${slug}/products`}>
              تصفح المنتجات
            </Link>
          </p>
        )}
        {hasProblem && (
          <p className="st-alert" role="alert">
            عدّل المنتجات المعلّمة في السلة لإتمام الطلب.
          </p>
        )}
        {checkout.methods.length === 0 && (
          <p className="st-alert">لا توجد طريقة استلام متاحة الآن.</p>
        )}
        {error && (
          <p className="st-alert" role="alert">
            {error}
          </p>
        )}
        <Honeypot />
        <button className="st-btn st-btn-fill st-btn-big" disabled={busy || blocked}>
          {busy ? 'جارٍ إرسال الطلب' : repriced ? 'تأكيد الطلب بالإجمالي الجديد' : 'تأكيد الطلب'}
        </button>
      </form>
    </div>
  );
}

function Line({
  slug,
  line,
  priced,
  currency,
}: {
  slug: string;
  line: CartLine;
  priced: QuoteLine | undefined;
  currency: string;
}) {
  const name = priced?.name || (priced ? 'منتج لم يعد متاحًا' : 'منتج');
  const problem = priced?.problem;
  // The exact number is told only when stock is low.
  const left = priced?.left ?? null;
  const gone = problem === 'GONE' || problem === 'OUT';
  return (
    <li className="st-line" data-problem={problem ? true : undefined}>
      <Photo src={imageUrl(slug, priced?.imageId)} alt="" />
      <div className="st-line-body">
        <p className="st-line-name">{name}</p>
        {priced?.price && !gone && (
          <p className="st-muted">{moneyText(priced.price, currency)} للقطعة</p>
        )}
        {priced?.offer && !gone && <p className="st-offer">عرض: {priced.offer}</p>}
        {problem === 'GONE' && <p className="st-out">لم يعد هذا المنتج معروضًا.</p>}
        {problem === 'OUT' && <p className="st-out">نفد من المخزون.</p>}
        {problem === 'SHORT' && left === null && (
          <p className="st-out">الكمية المطلوبة أكبر من المتاح. قلّل الكمية.</p>
        )}
        {problem === 'SHORT' && left !== null && (
          <p className="st-out">
            المتاح {left} فقط.{' '}
            <button
              type="button"
              className="st-link"
              onClick={() => setQty(slug, line.productId, left)}
            >
              اجعل الكمية {left}
            </button>
          </p>
        )}
        <div className="st-line-actions">
          {!gone && (
            <QtyStepper
              label={name}
              value={line.qty}
              max={MAX_QTY}
              onChange={(n) => setQty(slug, line.productId, n)}
            />
          )}
          <button
            type="button"
            className="st-link"
            aria-label={`حذف ${name}`}
            onClick={() => removeFromCart(slug, line.productId)}
          >
            حذف
          </button>
        </div>
      </div>
      <p className="st-line-total">
        {priced?.fullTotal && !gone && (
          <del className="st-muted">{moneyText(priced.fullTotal, currency)}</del>
        )}
        {priced?.total && !gone ? moneyText(priced.total, currency) : ''}
      </p>
    </li>
  );
}
