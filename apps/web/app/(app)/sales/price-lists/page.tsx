'use client';

import { useState, type FormEvent } from 'react';
import { PRICE } from '../../../../components/sales/amounts';
import { latin, Messages, useAction, useLoad, useMoney } from '../../../../components/sales/common';
import {
  itemLabel,
  ITEMS,
  PRICE_LISTS,
  useSearchList,
  type Item,
  type PriceList,
  type PriceListRow,
} from '../../../../components/sales/data';
import { Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

function Prices({ list, onChange }: { list: PriceList; onChange: () => void }) {
  const { access } = useSession();
  const { money } = useMoney();
  const manage = can(access, 'sales.settings.manage');
  const rows = useLoad(() => api<PriceListRow[]>(`${PRICE_LISTS}/${list.id}/items`), list.id);
  const items = useSearchList<Item>(ITEMS);
  const [itemId, setItemId] = useState('');
  const [price, setPrice] = useState('');
  const { busy, error, notice, run } = useAction();
  const valid = Boolean(itemId) && PRICE.test(price);

  async function set(id: string, unitPrice: string | null) {
    const ok = await run(async () => {
      await api(`${PRICE_LISTS}/${list.id}/items/${id}`, { method: 'PUT', body: { unitPrice } });
      return unitPrice === null ? 'حُذف السعر.' : 'حُفظ السعر.';
    });
    if (ok) {
      rows.reload();
      onChange();
    }
    return ok;
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    if (await set(itemId, price)) {
      setItemId('');
      setPrice('');
    }
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2>أسعار «{list.name}»</h2>
      </div>
      <Messages error={error ?? rows.error ?? items.error} notice={notice} />
      {manage ? (
        <form className="t-panel-b t-row" onSubmit={(e) => void save(e)}>
          <Field
            label="بحث عن صنف"
            placeholder="الرمز أو الاسم أو الباركود"
            maxLength={100}
            onChange={(e) => void items.search(e.target.value)}
          />
          <SelectField label="الصنف" value={itemId} onChange={(e) => setItemId(e.target.value)}>
            <option value="">اختر صنفًا</option>
            {items.rows
              .filter((x) => x.isActive)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {itemLabel(x)}
                </option>
              ))}
          </SelectField>
          <Field
            label="السعر في القائمة"
            inputMode="decimal"
            dir="ltr"
            value={price}
            onChange={(e) => setPrice(latin(e.target.value))}
          />
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            حفظ السعر
          </button>
        </form>
      ) : null}
      {!rows.data ? (
        rows.error ? null : (
          <Loading />
        )
      ) : rows.data.length === 0 ? (
        <Empty title="لا توجد أسعار في القائمة" icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>الصنف</th>
                <th className="n">سعر البيع الأساسي</th>
                <th className="n">سعر القائمة</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.data.map((r) => (
                <tr key={r.itemId}>
                  <td>
                    {r.sku} {r.nameAr}
                  </td>
                  <td className="n t-num">{r.salePrice ? money(r.salePrice) : '—'}</td>
                  <td className="n t-num">{money(r.unitPrice)}</td>
                  <td>
                    {manage ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        disabled={busy}
                        aria-label={`حذف سعر ${r.sku}`}
                        onClick={() => void set(r.itemId, null)}
                      >
                        حذف
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function PriceListsPage() {
  const { access } = useSession();
  const manage = can(access, 'sales.settings.manage');
  const lists = useLoad(() => api<PriceList[]>(PRICE_LISTS), access.companyId);
  const [selectedId, setSelectedId] = useState('');
  const [name, setName] = useState('');
  const { busy, error, notice, run } = useAction();
  const selected = lists.data?.find((l) => l.id === selectedId);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const ok = await run(async () => {
      const r = await api<{ id: string }>(PRICE_LISTS, {
        method: 'POST',
        body: { name: name.trim() },
      });
      setSelectedId(r.id);
      return 'أُنشئت القائمة.';
    });
    if (ok) {
      setName('');
      lists.reload();
    }
  }

  async function toggle(l: PriceList) {
    await run(async () => {
      await api(`${PRICE_LISTS}/${l.id}`, { method: 'PATCH', body: { isActive: !l.isActive } });
      return l.isActive ? 'أوقفت القائمة.' : 'فُعّلت القائمة.';
    });
    lists.reload();
  }

  return (
    <>
      <div className="t-ph">
        <h1>قوائم الأسعار</h1>
      </div>
      <p className="t-muted">
        أضف أسعارًا خاصة (جملة مثلًا) واختر القائمة في بيانات العميل، فتبدأ سطور عروضه وأوامره
        وفواتيره بها. نقطة البيع تبيع بالسعر الأساسي.
      </p>
      <Messages error={error ?? lists.error} notice={notice} />
      <section className="t-panel">
        {manage ? (
          <form className="t-panel-b t-row" onSubmit={(e) => void create(e)}>
            <Field
              label="اسم قائمة جديدة"
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button type="submit" className="t-btn t-btn-primary" disabled={busy || !name.trim()}>
              إنشاء
            </button>
          </form>
        ) : null}
        {!lists.data ? (
          lists.error ? null : (
            <Loading />
          )
        ) : lists.data.length === 0 ? (
          <Empty title="لا توجد قوائم أسعار" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>القائمة</th>
                  <th className="n">عدد الأصناف</th>
                  <th>الحالة</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {lists.data.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-pressed={l.id === selectedId}
                        onClick={() => setSelectedId(l.id)}
                      >
                        {l.name}
                      </button>
                    </td>
                    <td className="n t-num">{l.itemCount}</td>
                    <td>{l.isActive ? 'مفعّلة' : 'موقوفة'}</td>
                    <td>
                      {manage ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          aria-label={`${l.isActive ? 'إيقاف' : 'تفعيل'} ${l.name}`}
                          onClick={() => void toggle(l)}
                        >
                          {l.isActive ? 'إيقاف' : 'تفعيل'}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {selected ? (
        <Prices key={selected.id} list={selected} onChange={() => lists.reload()} />
      ) : null}
    </>
  );
}
