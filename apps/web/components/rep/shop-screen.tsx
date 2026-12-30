'use client';

import { add, compare, offerDiscounts, offersRunning, type Offer } from '@trova/money';
import { useState } from 'react';
import { tr } from '../../lib/i18n';
import { ASSET_KINDS, NO_SALE_REASONS } from '../../lib/messages/distribution';
import { priceSale } from '../../lib/pos/sale';
import { typedNumber, type Op, type Outcome, type Shop, type VanItem } from '../../lib/rep/queue';
import { OUTCOME } from '../distribution/data';
import { Alert, Field, SelectField } from '../ui';

type Tab = 'sale' | 'collect' | 'return' | 'visit';
const TABS: [Tab, string][] = [
  ['sale', 'بيع'],
  ['collect', 'تحصيل'],
  ['return', 'مرتجع'],
  ['visit', 'زيارة'],
];

/** Where the phone is, if the rep allows it: nothing waits on it more than a few seconds. */
function position(): Promise<{ latitude?: number; longitude?: number }> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude }),
      () => resolve({}),
      { timeout: 5000, maximumAge: 60_000 },
    );
  });
}

const base = (customerId: string) => ({
  id: crypto.randomUUID(),
  at: new Date().toISOString(),
  customerId,
});

export function ShopScreen({
  shop,
  items,
  currency,
  onBack,
  onRecord,
}: {
  shop: Shop;
  items: VanItem[];
  currency: string;
  onBack: () => void;
  onRecord: (op: Op, message: string) => boolean;
}) {
  const [tab, setTab] = useState<Tab>('sale');
  return (
    <section className="t-panel rep-panel">
      <div className="t-row">
        <h2>{shop.nameAr}</h2>
        {shop.phone ? (
          <a className="t-btn t-btn-ghost" href={`tel:${shop.phone}`}>
            {tr('اتصال')}
          </a>
        ) : null}
        <button type="button" className="t-btn t-btn-ghost t-push" onClick={onBack}>
          {tr('رجوع')}
        </button>
      </div>
      <p className="t-muted">
        {tr('عليه')}: {shop.balance} {currency}
      </p>
      {shop.assets?.length ? (
        <p className="t-muted">
          {tr('أصول الشركة عنده')}:{' '}
          {shop.assets
            .map((a) => `${tr(ASSET_KINDS[a.kind]!)} ${a.code} ${a.description ?? ''}`.trim())
            .join(' · ')}
        </p>
      ) : null}
      <div className="t-row" role="tablist">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 't-btn t-btn-primary' : 't-btn t-btn-ghost'}
            onClick={() => setTab(key)}
          >
            {tr(label)}
          </button>
        ))}
      </div>
      {tab === 'sale' ? (
        <Sale shop={shop} items={items} currency={currency} onRecord={onRecord} />
      ) : tab === 'collect' ? (
        <Collect shop={shop} currency={currency} onRecord={onRecord} />
      ) : tab === 'return' ? (
        <Return shop={shop} onRecord={onRecord} />
      ) : (
        <Visit shop={shop} onRecord={onRecord} />
      )}
    </section>
  );
}

type OnRecord = (op: Op, message: string) => boolean;

function Sale({
  shop,
  items,
  currency,
  onRecord,
}: {
  shop: Shop;
  items: VanItem[];
  currency: string;
  onRecord: OnRecord;
}) {
  const [qty, setQty] = useState<Partial<globalThis.Record<string, string>>>({});
  const [lots, setLots] = useState<Partial<globalThis.Record<string, string>>>({});
  const [error, setError] = useState<string | null>(null);

  const priceOf = (i: VanItem) =>
    shop.prices[i.itemId] ?? { unitPrice: i.unitPrice, gross: i.priceWithTax };

  const day = new Date().toLocaleDateString('en-CA');
  const running = (itemId: string) =>
    offersRunning(items.find((i) => i.itemId === itemId)?.offers ?? [], day);
  const terms = (o: Offer) =>
    o.kind === 'percent'
      ? tr('خصم {percent}% من {qty} فأكثر', { percent: o.percent!, qty: o.minQty })
      : tr('اشترِ {qty} وخذ {free} مجانًا', { qty: o.minQty, free: o.freeQty! });

  const picked = () =>
    items.flatMap((i) => {
      const typed = qty[i.itemId]?.trim();
      if (!typed) return [];
      const amount = typedNumber(typed, 4);
      if (!amount || compare(amount, '0') <= 0) throw new Error(tr('الكمية غير صحيحة.'));
      if (compare(amount, i.qty) > 0)
        throw new Error(`${i.name}: ${tr('أكبر من الكمية الموجودة على السيارة.')}`);
      const lot = lots[i.itemId] ?? '';
      if (i.tracking !== 'none') {
        if (!lot) throw new Error(`${i.name}: ${tr('اختر التشغيلة.')}`);
        const left = i.lots?.find((l) => l.lotCode === lot)?.qty ?? '0';
        if (compare(amount, left) > 0) throw new Error(`${i.name}: ${tr('أكبر من التشغيلة.')}`);
      }
      const price = priceOf(i);
      return [
        {
          itemId: i.itemId,
          qty: amount,
          ...(price.gross
            ? { unitPrice: price.gross, priceIncludesTax: true as const }
            : { unitPrice: price.unitPrice }),
          taxCodeId: i.taxCodeId,
          taxRate: i.taxRate,
          ...(i.tracking !== 'none' ? { lotCode: lot } : {}),
        },
      ];
    });

  const lines = () => {
    const chosen = picked();
    const off = offerDiscounts(chosen, running, currency);
    return chosen.map((l, i) => (compare(off[i]!, '0') > 0 ? { ...l, discount: off[i] } : l));
  };

  let total = '0';
  try {
    const now = lines();
    if (now.length) total = priceSale(now, currency).total;
  } catch {
    total = '0';
  }

  function sell(cash: boolean) {
    setError(null);
    try {
      const picked = lines();
      if (!picked.length) throw new Error(tr('اكتب كمية لصنف واحد على الأقل.'));
      const priced = priceSale(picked, currency);
      onRecord(
        {
          ...base(shop.id),
          kind: 'sale',
          lines: priced.lines.map(({ net: _net, tax: _tax, ...l }) => l),
          total: priced.total,
          paid: cash ? priced.total : '0',
        },
        `${tr('سُجِّل البيع')}: ${priced.total} ${currency}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('الكمية غير صحيحة.'));
    }
  }

  if (!items.length) return <p className="t-muted">{tr('السيارة فارغة.')}</p>;
  return (
    <>
      {error ? <Alert tone="bad" title={error} /> : null}
      <ul className="t-list">
        {items.map((i) => {
          const price = priceOf(i);
          return (
            <li key={i.itemId} className="t-list-row t-row">
              <span>
                <strong>{i.name}</strong>
                {running(i.itemId).map((o, n) => (
                  <span key={n} className="t-muted" style={{ display: 'block' }}>
                    {tr('عرض')}: {terms(o)}
                  </span>
                ))}
                <span className="t-muted">
                  {' '}
                  {price.gross ?? price.unitPrice} · {tr('على السيارة')} {i.qty} {i.unit}
                </span>
              </span>
              <span className="t-row t-push">
                {i.tracking !== 'none' ? (
                  <SelectField
                    label={tr('التشغيلة')}
                    value={lots[i.itemId] ?? ''}
                    onChange={(e) => setLots({ ...lots, [i.itemId]: e.target.value })}
                  >
                    <option value="">{tr('اختر')}</option>
                    {i.lots
                      ?.filter((l) => compare(l.qty, '0') > 0)
                      .map((l) => (
                        <option key={l.lotCode} value={l.lotCode}>
                          {l.lotCode} ({l.qty})
                        </option>
                      ))}
                  </SelectField>
                ) : null}
                <Field
                  label={`${tr('كمية')} ${i.name}`}
                  inputMode="decimal"
                  value={qty[i.itemId] ?? ''}
                  onChange={(e) => setQty({ ...qty, [i.itemId]: e.target.value })}
                />
              </span>
            </li>
          );
        })}
      </ul>
      <div className="t-row">
        <strong>
          {tr('الإجمالي')}: {total} {currency}
        </strong>
        <span className="t-row t-push">
          <button type="button" className="t-btn t-btn-primary" onClick={() => sell(true)}>
            {tr('بيع نقدي')}
          </button>
          <button type="button" className="t-btn" onClick={() => sell(false)}>
            {tr('بيع آجل')}
          </button>
        </span>
      </div>
    </>
  );
}

function Collect({
  shop,
  currency,
  onRecord,
}: {
  shop: Shop;
  currency: string;
  onRecord: OnRecord;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const amount = typedNumber(text, 2);
        if (!amount || compare(amount, '0') <= 0) return setError(tr('المبلغ غير صحيح.'));
        setError(null);
        onRecord(
          { ...base(shop.id), kind: 'collect', amount },
          `${tr('سُجِّل التحصيل')}: ${amount} ${currency}`,
        );
      }}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('المبلغ المحصّل')}
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className="t-btn t-btn-primary">
        {tr('تسجيل التحصيل')}
      </button>
    </form>
  );
}

function Return({ shop, onRecord }: { shop: Shop; onRecord: OnRecord }) {
  const [invoiceId, setInvoiceId] = useState('');
  const [qty, setQty] = useState<{ [line: number]: string }>({});
  const [reason, setReason] = useState('');
  const [condition, setCondition] = useState<'good' | 'damaged' | 'expired'>('good');
  const [error, setError] = useState<string | null>(null);
  const invoice = shop.invoices.find((i) => i.id === invoiceId);
  if (!shop.invoices.length) {
    return (
      <p className="t-muted">{tr('لا توجد فواتير من سيارتك لهذا العميل خلال آخر 30 يومًا.')}</p>
    );
  }

  function send() {
    setError(null);
    if (!invoice) return setError(tr('اختر الفاتورة.'));
    const lines: { invoiceLineNo: number; qty: string }[] = [];
    for (const l of invoice.lines) {
      const typed = qty[l.lineNo]?.trim();
      if (!typed) continue;
      const amount = typedNumber(typed, 4);
      if (!amount || compare(amount, '0') <= 0 || compare(amount, l.left) > 0) {
        return setError(`${l.name}: ${tr('الكمية غير صحيحة.')}`);
      }
      lines.push({ invoiceLineNo: l.lineNo, qty: add('0', amount) });
    }
    if (!lines.length) return setError(tr('اكتب كمية لصنف واحد على الأقل.'));
    if (!reason.trim()) return setError(tr('اكتب سبب المرتجع.'));
    onRecord(
      {
        ...base(shop.id),
        kind: 'return',
        invoiceId: invoice.id,
        lines,
        reason: reason.trim(),
        ...(condition !== 'good' ? { condition } : {}),
      },
      tr('سُجِّل المرتجع.'),
    );
  }

  return (
    <>
      {error ? <Alert tone="bad" title={error} /> : null}
      <SelectField
        label={tr('الفاتورة')}
        value={invoiceId}
        onChange={(e) => {
          setInvoiceId(e.target.value);
          setQty({});
        }}
      >
        <option value="">{tr('اختر')}</option>
        {shop.invoices.map((i) => (
          <option key={i.id} value={i.id}>
            {i.number} · {i.date}
          </option>
        ))}
      </SelectField>
      {invoice ? (
        <ul className="t-list">
          {invoice.lines
            .filter((l) => compare(l.left, '0') > 0)
            .map((l) => (
              <li key={l.lineNo} className="t-list-row t-row">
                <span>
                  <strong>{l.name}</strong>
                  <span className="t-muted">
                    {' '}
                    {tr('الباقي')} {l.left}
                  </span>
                </span>
                <span className="t-push">
                  <Field
                    label={`${tr('مرتجع')} ${l.name}`}
                    inputMode="decimal"
                    value={qty[l.lineNo] ?? ''}
                    onChange={(e) => setQty({ ...qty, [l.lineNo]: e.target.value })}
                  />
                </span>
              </li>
            ))}
        </ul>
      ) : null}
      <SelectField
        label={tr('حالة البضاعة المرتجعة')}
        value={condition}
        onChange={(e) => setCondition(e.target.value as 'good' | 'damaged' | 'expired')}
      >
        <option value="good">{tr('سليمة (ترجع للبيع من السيارة)')}</option>
        <option value="damaged">{tr('تالفة (تذهب لمستودع التالف)')}</option>
        <option value="expired">{tr('منتهية الصلاحية (تذهب لمستودع التالف)')}</option>
      </SelectField>
      <Field
        label={tr('سبب المرتجع')}
        maxLength={300}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <button type="button" className="t-btn t-btn-primary" onClick={send}>
        {tr('تسجيل المرتجع')}
      </button>
    </>
  );
}

function Visit({ shop, onRecord }: { shop: Shop; onRecord: OnRecord }) {
  const [outcome, setOutcome] = useState<Exclude<Outcome, 'sold'>>('visited');
  const [why, setWhy] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (outcome === 'no_sale' && !why) return;
        setBusy(true);
        void position().then((where) => {
          const saved = onRecord(
            {
              ...base(shop.id),
              kind: 'visit',
              outcome,
              ...(outcome === 'no_sale' ? { reason: why } : {}),
              ...(note.trim() ? { note: note.trim() } : {}),
              ...where,
            },
            tr('سُجِّلت الزيارة.'),
          );
          if (!saved) setBusy(false);
        });
      }}
    >
      <SelectField
        label={tr('نتيجة الزيارة')}
        value={outcome}
        onChange={(e) => setOutcome(e.target.value as Exclude<Outcome, 'sold'>)}
      >
        {(['visited', 'no_sale', 'closed'] as const).map((o) => (
          <option key={o} value={o}>
            {tr(OUTCOME[o].text)}
          </option>
        ))}
      </SelectField>
      {outcome === 'no_sale' ? (
        <SelectField
          label={tr('سبب عدم البيع')}
          required
          value={why}
          onChange={(e) => setWhy(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {Object.entries(NO_SALE_REASONS).map(([key, label]) => (
            <option key={key} value={key}>
              {tr(label)}
            </option>
          ))}
        </SelectField>
      ) : null}
      <Field
        label={tr('ملاحظة (اختياري)')}
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <button type="submit" className="t-btn t-btn-primary" disabled={busy}>
        {tr('تسجيل الزيارة')}
      </button>
    </form>
  );
}
