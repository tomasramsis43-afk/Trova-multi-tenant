'use client';

import { mul, round } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { latin } from '../../../../components/inventory/common';
import { PHARM, shortQty } from '../../../../components/pharmacy/data';
import { errorText, Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { PHARMACY_ERRORS } from '../../../../lib/messages/pharmacy';

interface Row {
  itemId: string;
  name: string;
  unit: string;
  onHand: string;
  sold: string;
  onOrder: string;
  suggested: string;
  packUnit: string | null;
  packFactor: string | null;
  supplierId: string | null;
  supplier: string | null;
  price: string | null;
  taxCodeId: string | null;
}

/** The quantity offered: whole packs when the item has them. */
const offered = (r: Row) =>
  String(
    r.packFactor ? Math.ceil(Number(r.suggested) / Number(r.packFactor)) : Number(r.suggested),
  );

export default function ReorderPage() {
  const options = useLoad(
    async () => {
      const [warehouses, suppliers, taxes] = await Promise.all([
        api<{ id: string; nameAr: string }[]>('/v1/inventory/warehouses'),
        api<{ id: string; nameAr: string }[]>('/v1/purchases/suppliers?limit=200'),
        api<{ id: string; rate: string; category: string; isActive: boolean }[]>(
          '/v1/purchases/tax-codes',
        ),
      ]);
      // For a medicine never bought before: the standard rate, else whatever is in use.
      const live = taxes.filter((t) => t.isActive);
      const tax = live.find((t) => t.category === 'S' && Number(t.rate) > 0) ?? live[0];
      return { warehouses, suppliers, taxId: tax?.id };
    },
    '',
    PHARMACY_ERRORS,
  );
  const [warehouseId, setWarehouseId] = useState('');
  const [days, setDays] = useState('30');
  const [cover, setCover] = useState('30');
  const [supplierId, setSupplierId] = useState('');
  /** What the user changed: a quantity, or nothing to leave the item out. */
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [made, setMade] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const warehouse = warehouseId || options.data?.warehouses[0]?.id || '';
  const query = `warehouseId=${warehouse}&days=${days}&cover=${cover}`;
  // The answer keeps its question, so rows of one warehouse are never ordered into another.
  const list = useLoad(
    async () => ({
      query,
      rows: warehouse ? await api<Row[]>(`${PHARM}/reorder?${query}`) : [],
    }),
    query,
    PHARMACY_ERRORS,
  );
  const loaded = list.data?.query === query ? list.data.rows : null;
  if (!options.data) return <Pending error={options.error} retry={options.reload} />;

  // Another supplier's items are left out once a supplier is chosen; never bought ones stay.
  const rows = (loaded ?? []).filter(
    (r) => !supplierId || !r.supplierId || r.supplierId === supplierId,
  );
  const qtyOf = (r: Row) => typed[r.itemId] ?? offered(r);
  const chosen = rows.filter((r) => /^\d{1,9}$/.test(qtyOf(r)) && Number(qtyOf(r)) > 0);

  async function order() {
    setBusy(true);
    setError(null);
    try {
      const { id } = await api<{ id: string }>('/v1/purchases/orders', {
        method: 'POST',
        body: {
          supplierId,
          warehouseId: warehouse,
          date: today(),
          lines: chosen.map((r) => ({
            itemId: r.itemId,
            taxCodeId: r.taxCodeId ?? options.data!.taxId,
            ...(r.packUnit && r.packFactor
              ? {
                  pack: {
                    unit: r.packUnit,
                    factor: r.packFactor,
                    qty: qtyOf(r),
                    unitPrice: round(mul(r.price ?? '0', r.packFactor), 4),
                  },
                }
              : { qty: qtyOf(r), unitPrice: r.price ?? '0' }),
          })),
        },
      });
      setMade(id);
    } catch (err) {
      setError(errorText(err, PHARMACY_ERRORS));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('اقتراح الشراء')}</h1>
          <p className="t-muted">
            {tr(
              'من سرعة البيع في المستودع، ناقص الرصيد الصالح وما في أوامر الشراء (ومنها المسودات).',
            )}
          </p>
        </div>
      </div>
      <div className="t-row">
        <SelectField
          label={tr('المستودع')}
          value={warehouse}
          onChange={(e) => {
            setWarehouseId(e.target.value);
            setTyped({});
            setMade(null);
          }}
        >
          {options.data.warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.nameAr}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('البيع خلال')}
          value={days}
          onChange={(e) => setDays(e.target.value)}
        >
          {['30', '60', '90'].map((d) => (
            <option key={d} value={d}>
              {tr('آخر {n} يوم', { n: d })}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('يكفي لمدة')}
          value={cover}
          onChange={(e) => setCover(e.target.value)}
        >
          {['7', '15', '30', '60'].map((d) => (
            <option key={d} value={d}>
              {tr('{n} يوم', { n: d })}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('المورد')}
          value={supplierId}
          onChange={(e) => {
            setSupplierId(e.target.value);
            setMade(null);
          }}
        >
          <option value="">{tr('كل الموردين')}</option>
          {options.data.suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.nameAr}
            </option>
          ))}
        </SelectField>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {made ? (
        <Alert tone="info" title={tr('أُنشئ أمر الشراء كمسودة.')}>
          <Link href={`/purchases/orders?id=${made}`}>{tr('افتح الأمر وراجعه')}</Link>
        </Alert>
      ) : null}
      {!loaded ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {rows.length ? (
            <>
              <div className="t-tablewrap">
                <table className="t-table t-cardlist">
                  <thead>
                    <tr>
                      <th>{tr('الدواء')}</th>
                      <th>{tr('الرصيد')}</th>
                      <th>{tr('المبيع')}</th>
                      <th>{tr('في الطلب')}</th>
                      <th>{tr('آخر مورد')}</th>
                      <th>{tr('الكمية المطلوبة')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.itemId}>
                        <td data-label={tr('الدواء')} className="c-title">
                          {r.name}
                        </td>
                        <td data-label={tr('الرصيد')} className="t-num">
                          {shortQty(r.onHand)} {r.unit}
                        </td>
                        <td data-label={tr('المبيع')} className="t-num">
                          {shortQty(r.sold)}
                        </td>
                        <td data-label={tr('في الطلب')} className="t-num">
                          {shortQty(r.onOrder)}
                        </td>
                        <td data-label={tr('آخر مورد')}>{r.supplier ?? '—'}</td>
                        <td data-label={tr('الكمية المطلوبة')}>
                          <input
                            className="t-input t-num"
                            style={{ maxWidth: 90 }}
                            inputMode="numeric"
                            aria-label={tr('كمية {name}', { name: r.name })}
                            value={qtyOf(r)}
                            onChange={(e) =>
                              setTyped({
                                ...typed,
                                [r.itemId]: latin(e.target.value).replace(/\D/g, ''),
                              })
                            }
                          />{' '}
                          {r.packUnit ?? r.unit}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={
                  busy || made !== null || !supplierId || !chosen.length || !options.data.taxId
                }
                onClick={() => void order()}
              >
                {tr('إنشاء أمر شراء')}
              </button>
              {supplierId ? null : <p className="t-muted">{tr('اختر المورد لإنشاء الأمر.')}</p>}
            </>
          ) : (
            <Empty title={tr('لا يوجد ما يحتاج طلبًا الآن')} />
          )}
        </section>
      )}
    </>
  );
}
