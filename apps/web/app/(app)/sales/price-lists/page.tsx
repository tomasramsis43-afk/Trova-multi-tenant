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
import { priceRows, SheetError } from '../../../../lib/import/price-rows';
import { pricesWithTax } from '../../../../lib/journey';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

function Prices({ list, onChange }: { list: PriceList; onChange: () => void }) {
  const { access } = useSession();
  const { money } = useMoney();
  const manage = can(access, 'sales.settings.manage');
  const rows = useLoad(() => api<PriceListRow[]>(`${PRICE_LISTS}/${list.id}/items`), list.id);
  const items = useSearchList<Item>(ITEMS);
  const [itemId, setItemId] = useState('');
  const [price, setPrice] = useState('');
  const shop = pricesWithTax(access.company.sector);
  /** Null until ticked by hand: the box follows the picked item. */
  const [ticked, setTicked] = useState<boolean | null>(null);
  const [fileInside, setFileInside] = useState(shop);
  const item = items.byId.get(itemId);
  // As the item's own price is typed; a shop's way where it has none.
  const inside =
    ticked ?? (item?.salePriceGross != null || (shop && (item?.salePrice ?? null) === null));
  const { busy, error, notice, run } = useAction();
  const [sheetError, setSheetError] = useState<string | null>(null);
  const valid = Boolean(itemId) && PRICE.test(price);

  async function set(id: string, body: { unitPrice: string | null } | { unitPriceGross: string }) {
    const removed = 'unitPrice' in body && body.unitPrice === null;
    const ok = await run(async () => {
      await api(`${PRICE_LISTS}/${list.id}/items/${id}`, { method: 'PUT', body });
      return removed ? tr('حُذف السعر.') : tr('حُفظ السعر.');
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
    if (await set(itemId, inside ? { unitPriceGross: price } : { unitPrice: price })) {
      setItemId('');
      setPrice('');
      setTicked(null);
    }
  }

  async function load(file: File) {
    setSheetError(null);
    let sheet: ReturnType<typeof priceRows>;
    try {
      sheet = priceRows(new Uint8Array(await file.arrayBuffer()));
    } catch (e) {
      setSheetError(
        e instanceof SheetError ? e.message : tr('تعذرت قراءة الملف. استخدم xlsx أو csv.'),
      );
      return;
    }
    let unknown: { row: number; sku: string }[] = [];
    const ok = await run(async () => {
      const r = await api<{ saved: number; unknown: typeof unknown }>(
        `${PRICE_LISTS}/${list.id}/import`,
        {
          method: 'POST',
          body: { rows: sheet, ...(fileInside ? { pricesIncludeTax: true } : {}) },
        },
      );
      unknown = r.unknown;
      return r.unknown.length > 0
        ? undefined
        : tr('حُفظ {saved} سعرًا.', { saved: r.saved }, r.saved === 1 ? 'one' : undefined);
    });
    if (unknown.length > 0) {
      const first = unknown
        .slice(0, 10)
        .map((u) => tr('سطر {row}: {sku}', { row: u.row, sku: u.sku }));
      setSheetError(tr('لم يُحفظ شيء. رموز غير معروفة: {list}', { list: first.join(tr('، ')) }));
    } else if (ok) {
      rows.reload();
      onChange();
    }
  }

  /** A price as it was typed, saying so when that is with the tax inside. */
  const shown = (net: string | null, gross: string | null | undefined) => {
    if (gross == null) return net ? money(net) : '—';
    return (
      <>
        {money(gross)}
        <span className="t-sub">{tr('شامل الضريبة')}</span>
      </>
    );
  };

  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2>{tr('أسعار «{name}»', { name: list.name })}</h2>
      </div>
      <Messages error={sheetError ?? error ?? rows.error ?? items.error} notice={notice} />
      {manage ? (
        <form className="t-panel-b t-row" onSubmit={(e) => void save(e)}>
          <Field
            label={tr('بحث عن صنف')}
            placeholder={tr('الرمز أو الاسم أو الباركود')}
            maxLength={100}
            onChange={(e) => void items.search(e.target.value)}
          />
          <SelectField
            label={tr('الصنف')}
            value={itemId}
            onChange={(e) => {
              setItemId(e.target.value);
              setTicked(null);
            }}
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
            label={tr('السعر في القائمة')}
            inputMode="decimal"
            dir="ltr"
            value={price}
            onChange={(e) => setPrice(latin(e.target.value))}
          />
          <label className="t-check">
            <input type="checkbox" checked={inside} onChange={(e) => setTicked(e.target.checked)} />
            <span>{tr('السعر شامل الضريبة')}</span>
          </label>
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            {tr('حفظ السعر')}
          </button>
        </form>
      ) : null}
      {manage ? (
        <div className="t-panel-b t-row" style={{ flexWrap: 'wrap' }}>
          <label className="t-check">
            <input
              type="checkbox"
              checked={fileInside}
              disabled={busy}
              onChange={(e) => setFileInside(e.target.checked)}
            />
            <span>{tr('أسعار الملف شاملة الضريبة')}</span>
          </label>
          <label>
            {tr('استيراد من Excel أو CSV (العمود الأول رمز الصنف، والثاني السعر):')}{' '}
            <input
              type="file"
              accept=".xlsx,.csv,.txt"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void load(file);
              }}
            />
          </label>
        </div>
      ) : null}
      {!rows.data ? (
        rows.error ? null : (
          <Loading />
        )
      ) : rows.data.length === 0 ? (
        <Empty title={tr('لا توجد أسعار في القائمة')} icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('الصنف')}</th>
                <th className="n">{tr('سعر البيع الأساسي')}</th>
                <th className="n">{tr('سعر القائمة')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.data.map((r) => (
                <tr key={r.itemId}>
                  <td>
                    {r.sku} {r.nameAr}
                  </td>
                  <td className="n t-num">{shown(r.salePrice, r.salePriceGross)}</td>
                  <td className="n t-num">{shown(r.unitPrice, r.unitPriceGross)}</td>
                  <td>
                    {manage ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        disabled={busy}
                        aria-label={tr('حذف سعر {sku}', { sku: r.sku })}
                        onClick={() => void set(r.itemId, { unitPrice: null })}
                      >
                        {tr('حذف')}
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
      return tr('أُنشئت القائمة.');
    });
    if (ok) {
      setName('');
      lists.reload();
    }
  }

  async function toggle(l: PriceList) {
    await run(async () => {
      await api(`${PRICE_LISTS}/${l.id}`, { method: 'PATCH', body: { isActive: !l.isActive } });
      return l.isActive ? tr('أوقفت القائمة.') : tr('فُعّلت القائمة.');
    });
    lists.reload();
  }

  return (
    <>
      <div className="t-ph">
        <h1>{tr('قوائم الأسعار')}</h1>
      </div>
      <p className="t-muted">
        {tr(
          'أضف أسعارًا خاصة (جملة مثلًا) واختر القائمة في بيانات العميل، فتبدأ سطور عروضه وأوامره وفواتيره بها. ونقطة البيع تبيع بقائمة عميلها النقدي إن كانت له قائمة.',
        )}
      </p>
      <Messages error={error ?? lists.error} notice={notice} />
      <section className="t-panel">
        {manage ? (
          <form className="t-panel-b t-row" onSubmit={(e) => void create(e)}>
            <Field
              label={tr('اسم قائمة جديدة')}
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button type="submit" className="t-btn t-btn-primary" disabled={busy || !name.trim()}>
              {tr('إنشاء')}
            </button>
          </form>
        ) : null}
        {!lists.data ? (
          lists.error ? null : (
            <Loading />
          )
        ) : lists.data.length === 0 ? (
          <Empty title={tr('لا توجد قوائم أسعار')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('القائمة')}</th>
                  <th className="n">{tr('عدد الأصناف')}</th>
                  <th>{tr('الحالة')}</th>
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
                    <td>{l.isActive ? tr('مفعّلة') : tr('موقوفة')}</td>
                    <td>
                      {manage ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          aria-label={`${l.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')} ${l.name}`}
                          onClick={() => void toggle(l)}
                        >
                          {l.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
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
