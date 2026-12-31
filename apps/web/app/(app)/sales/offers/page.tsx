'use client';

import { useState, type FormEvent } from 'react';
import { latin, Messages, useAction, useLoad } from '../../../../components/sales/common';
import { itemLabel, ITEMS, useSearchList, type Item } from '../../../../components/sales/data';
import { Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { can } from '../../../../lib/nav';
import type { OfferRow } from '../../../../lib/offers';
import { useSession } from '../../../../lib/session';

const OFFERS = '/v1/sales/offers';
const AMOUNT = /^\d{1,12}(\.\d{1,3})?$/;
const today = () => new Date().toLocaleDateString('en-CA');

export default function OffersPage() {
  const { access } = useSession();
  const manage = can(access, 'sales.settings.manage');
  const rows = useLoad(() => api<OfferRow[]>(OFFERS), '');
  const items = useSearchList<Item>(ITEMS);
  const { busy, error, notice, run } = useAction();
  const [itemId, setItemId] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'percent' | 'bonus'>('percent');
  const [minQty, setMinQty] = useState('');
  const [value, setValue] = useState('');
  const [startsOn, setStartsOn] = useState(today());
  const [endsOn, setEndsOn] = useState('');
  const valid =
    Boolean(itemId && name.trim() && startsOn) &&
    AMOUNT.test(minQty) &&
    Number(minQty) > 0 &&
    AMOUNT.test(value) &&
    Number(value) > 0 &&
    (kind === 'bonus' || Number(value) <= 100) &&
    (!endsOn || endsOn >= startsOn);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const ok = await run(async () => {
      await api(OFFERS, {
        method: 'POST',
        body: {
          itemId,
          name: name.trim(),
          kind,
          minQty,
          ...(kind === 'percent' ? { percent: value } : { freeQty: value }),
          startsOn,
          ...(endsOn ? { endsOn } : {}),
        },
      });
      return tr('حُفظ العرض.');
    });
    if (ok) {
      setName('');
      setValue('');
      rows.reload();
    }
  }

  async function toggle(o: OfferRow) {
    const ok = await run(async () => {
      await api(`${OFFERS}/${o.id}`, { method: 'PATCH', body: { isActive: !o.isActive } });
    });
    if (ok) rows.reload();
  }

  const terms = (o: OfferRow) =>
    o.kind === 'percent'
      ? tr('خصم {percent}% من {qty} فأكثر', { percent: o.percent!, qty: o.minQty })
      : tr('اشترِ {qty} وخذ {free} مجانًا', { qty: o.minQty, free: o.freeQty! });

  return (
    <>
      <div className="t-ph">
        <h1>{tr('العروض')}</h1>
      </div>
      <p className="t-muted">
        {tr(
          'تُطبَّق تلقائيًا على كاشير نقطة البيع وجوال المندوب والمتجر الإلكتروني، وعلى الفاتورة بزر «طبّق العروض».',
        )}
      </p>
      <Messages error={error ?? rows.error ?? items.error} notice={notice} />
      {manage ? (
        <form className="t-panel t-panel-b t-row" onSubmit={(e) => void save(e)}>
          <Field
            label={tr('بحث عن صنف')}
            placeholder={tr('الرمز أو الاسم أو الباركود')}
            maxLength={100}
            onChange={(e) => void items.search(e.target.value)}
          />
          <SelectField
            label={tr('الصنف')}
            value={itemId}
            onChange={(e) => setItemId(e.target.value)}
          >
            <option value="">{tr('اختر صنفًا')}</option>
            {items.rows
              .filter((x) => x.isActive)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {itemLabel(x)}
                </option>
              ))}
          </SelectField>
          <Field
            label={tr('اسم العرض')}
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <SelectField
            label={tr('نوع العرض')}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as 'percent' | 'bonus');
              setValue('');
            }}
          >
            <option value="percent">{tr('خصم بالنسبة')}</option>
            <option value="bonus">{tr('كمية مجانية')}</option>
          </SelectField>
          <Field
            label={kind === 'percent' ? tr('من كمية') : tr('اشترِ كمية')}
            inputMode="decimal"
            dir="ltr"
            value={minQty}
            onChange={(e) => setMinQty(latin(e.target.value))}
          />
          <Field
            label={kind === 'percent' ? tr('نسبة الخصم %') : tr('الكمية المجانية')}
            inputMode="decimal"
            dir="ltr"
            value={value}
            onChange={(e) => setValue(latin(e.target.value))}
          />
          <Field
            label={tr('من تاريخ')}
            type="date"
            value={startsOn}
            onChange={(e) => setStartsOn(e.target.value)}
          />
          <Field
            label={tr('إلى تاريخ (اختياري)')}
            type="date"
            value={endsOn}
            onChange={(e) => setEndsOn(e.target.value)}
          />
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            {tr('أضف العرض')}
          </button>
        </form>
      ) : null}
      {!rows.data ? (
        <Loading />
      ) : !rows.data.length ? (
        <Empty title={tr('لا توجد عروض بعد')} icon="info" />
      ) : (
        <section className="t-panel">
          <ul className="t-list">
            {rows.data.map((o) => (
              <li key={o.id} className="t-list-row t-row">
                <span>
                  <strong>{o.name}</strong> · {o.sku} {o.itemName}
                  <span className="t-muted" style={{ display: 'block' }}>
                    {terms(o)} · {o.startsOn}
                    {o.endsOn ? ` → ${o.endsOn}` : ''}
                    {o.isActive ? '' : ` · ${tr('موقوف')}`}
                  </span>
                </span>
                {manage ? (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-push"
                    disabled={busy}
                    onClick={() => void toggle(o)}
                  >
                    {o.isActive ? tr('إيقاف') : tr('تشغيل')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
