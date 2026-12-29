'use client';

import { useState, type ReactNode } from 'react';
import {
  formatQty,
  itemLabel,
  useItems,
  useLoad,
  type Item,
  type Warehouse,
} from '../../../../components/inventory/common';
import { Alert, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { currencyLabel, formatAmount, formatDate } from '../../../../lib/format';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

const TABS = [
  ['balances', 'الأرصدة'],
  ['valuation', 'التقييم'],
  ['moves', 'الحركات'],
  ['lots', 'التشغيلات'],
  ['low', 'تحت حد الطلب'],
  ['slow', 'الراكد'],
] as const;
type Tab = (typeof TABS)[number][0];

const MOVE_KIND: Record<string, string> = {
  opening: 'رصيد افتتاحي',
  purchase_receipt: 'استلام شراء',
  return_in: 'مرتجع وارد',
  transfer_in: 'تحويل وارد',
  adjustment_in: 'تسوية زيادة',
  sale_issue: 'صرف مبيعات',
  return_out: 'مرتجع صادر',
  transfer_out: 'تحويل صادر',
  adjustment_out: 'تسوية نقص',
  internal_use: 'استخدام داخلي',
  production_out: 'صرف مواد خام للإنتاج',
  production_return: 'مواد خام مرتجعة من الإنتاج',
  production_in: 'استلام إنتاج تام',
  production_undo: 'عكس إنتاج تام',
  cost_adjustment: 'تسوية تكلفة',
};

interface Balance {
  itemId: string;
  warehouseId: string;
  qty: string;
  value: string;
  avgCost: string;
}
interface Move {
  id: string;
  warehouseId: string;
  kind: string;
  date: string;
  qty: string;
  unitCost: string;
  totalCost: string;
  memo: string | null;
  sourceType?: string;
}
interface Lot {
  itemId: string;
  warehouseId: string;
  lotCode: string;
  qty: string;
  expiryDate: string | null;
}
interface Low {
  itemId: string;
  sku: string;
  qty: string;
  reorderLevel: string;
}
interface Slow {
  itemId: string;
  warehouseId: string;
  qty: string;
  value: string;
  lastOut: string | null;
}

interface Names {
  item: (id: string) => string;
  warehouse: (id: string) => string;
}

function Table<T>({
  path,
  head,
  row,
  empty,
}: {
  path: string;
  head: string[];
  row: (r: T) => ReactNode[];
  empty: string;
}) {
  const { data, error } = useLoad<T[]>(path);
  if (error) return <Alert tone="bad" title={error} />;
  if (!data) return <Loading />;
  if (data.length === 0) return <Empty title={empty} icon="info" />;
  return (
    <div className="t-tablewrap">
      <table className="t-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((r, i) => (
            <tr key={i}>
              {row(r).map((c, j) => (
                <td key={j} className={typeof c === 'string' ? 't-num' : undefined}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Valuation() {
  const { access } = useSession();
  const { data, error } = useLoad<{ total: string; ledger: string }>('/v1/inventory/valuation');
  if (error) return <Alert tone="bad" title={error} />;
  if (!data) return <Loading />;
  const unit = currencyLabel(access.company.baseCurrency);
  const same = formatAmount(data.total) === formatAmount(data.ledger);
  return (
    <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
      <p style={{ margin: 0 }}>
        {tr('قيمة المخزون:')} <b className="t-num">{formatAmount(data.total)}</b> {unit}
      </p>
      <p style={{ margin: 0 }}>
        {tr('رصيد حساب المخزون في الأستاذ:')} <b className="t-num">{formatAmount(data.ledger)}</b>{' '}
        {unit}
      </p>
      {same ? (
        <span className="t-badge is-ok">{tr('مطابق')}</span>
      ) : (
        <span className="t-badge is-bad">{tr('غير مطابق')}</span>
      )}
    </div>
  );
}

export default function StockPage() {
  const { access } = useSession();
  // The valuation is the whole company's stock against the ledger.
  const tabs = TABS.filter(
    ([value]) => value !== 'valuation' || !access.branchOnly?.includes('inventory.stock.view'),
  );
  const [tab, setTab] = useState<Tab>('balances');
  const [itemId, setItemId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [expiring, setExpiring] = useState('');
  const [days, setDays] = useState('90');
  const { items, byId } = useItems();
  const warehouses = useLoad<Warehouse[]>('/v1/inventory/warehouses');
  const whById = new Map((warehouses.data ?? []).map((w) => [w.id, w]));
  const names: Names = {
    item: (id) => {
      const i: Item | undefined = byId.get(id);
      return i ? itemLabel(i) : id.slice(0, 8);
    },
    warehouse: (id) => whById.get(id)?.nameAr ?? id.slice(0, 8),
  };

  const filters = new URLSearchParams();
  if (itemId) filters.set('itemId', itemId);
  if (warehouseId) filters.set('warehouseId', warehouseId);
  const validDays = /^\d{1,4}$/.test(days) && Number(days) >= 1 && Number(days) <= 3650;
  const lotQuery = new URLSearchParams(filters);
  if (/^\d{1,4}$/.test(expiring) && Number(expiring) <= 3650) {
    lotQuery.set('expiringWithinDays', expiring);
  }
  const qs = (p: URLSearchParams) => (p.size ? `?${p}` : '');
  const filtered = tab === 'balances' || tab === 'moves' || tab === 'lots';

  return (
    <>
      <div className="t-ph">
        <h1>{tr('أرصدة المخزون والتقارير')}</h1>
      </div>
      <section className="t-panel">
        <div className="t-panel-h" style={{ flexWrap: 'wrap' }}>
          <div className="t-seg" role="group" aria-label={tr('التقرير')}>
            {tabs.map(([value, text]) => (
              <button
                key={value}
                type="button"
                aria-pressed={tab === value}
                onClick={() => setTab(value)}
              >
                {tr(text)}
              </button>
            ))}
          </div>
        </div>
        {filtered ? (
          <div className="t-panel-b t-row" style={{ flexWrap: 'wrap' }}>
            <SelectField
              label={tr('الصنف')}
              value={itemId}
              onChange={(e) => setItemId(e.target.value)}
            >
              <option value="">{tab === 'moves' ? tr('اختر صنفًا') : tr('كل الأصناف')}</option>
              {items
                .filter((i) => i.isStocked)
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {itemLabel(i)}
                  </option>
                ))}
            </SelectField>
            <SelectField
              label={tr('المستودع')}
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
            >
              <option value="">{tr('كل المستودعات')}</option>
              {(warehouses.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} {w.nameAr}
                </option>
              ))}
            </SelectField>
            {tab === 'lots' ? (
              <Field
                label={tr('تنتهي خلال (يوم)')}
                inputMode="numeric"
                value={expiring}
                onChange={(e) => setExpiring(e.target.value)}
              />
            ) : null}
          </div>
        ) : null}
        {tab === 'slow' ? (
          <div className="t-panel-b">
            <Field
              label={tr('بلا صرف منذ (يوم)')}
              inputMode="numeric"
              value={days}
              onChange={(e) => setDays(e.target.value)}
              error={validDays ? null : tr('من 1 إلى 3650')}
            />
          </div>
        ) : null}
        {tab === 'balances' ? (
          <Table<Balance>
            path={`/v1/inventory/stock${qs(filters)}`}
            head={[tr('الصنف'), tr('المستودع'), tr('الكمية'), tr('متوسط التكلفة'), tr('القيمة')]}
            empty={tr('لا توجد أرصدة')}
            row={(r) => [
              <span key="i">{names.item(r.itemId)}</span>,
              <span key="w">{names.warehouse(r.warehouseId)}</span>,
              formatQty(r.qty),
              formatAmount(r.avgCost, 4),
              formatAmount(r.value),
            ]}
          />
        ) : null}
        {tab === 'valuation' ? <Valuation /> : null}
        {tab === 'moves' ? (
          itemId ? (
            <Table<Move>
              path={`/v1/inventory/moves${qs(filters)}&limit=200`}
              head={[
                tr('التاريخ'),
                tr('النوع'),
                tr('المستودع'),
                tr('الكمية'),
                tr('تكلفة الوحدة'),
                tr('الإجمالي'),
                tr('البيان'),
              ]}
              empty={tr('لا توجد حركات')}
              row={(m) => [
                formatDate(m.date),
                <span key="k">
                  {m.sourceType === 'stock_adjustment_reversal' && m.kind !== 'cost_adjustment'
                    ? tr('عكس تسوية')
                    : tr(MOVE_KIND[m.kind] ?? m.kind)}
                </span>,
                <span key="w">{names.warehouse(m.warehouseId)}</span>,
                formatQty(m.qty),
                formatAmount(m.unitCost, 4),
                formatAmount(m.totalCost),
                <span key="m">{m.memo ?? ''}</span>,
              ]}
            />
          ) : (
            <Empty title={tr('اختر صنفًا لعرض حركاته')} icon="info" />
          )
        ) : null}
        {tab === 'lots' ? (
          <Table<Lot>
            path={`/v1/inventory/lots${qs(lotQuery)}`}
            head={[tr('الصنف'), tr('المستودع'), tr('التشغيلة'), tr('الكمية'), tr('تاريخ الانتهاء')]}
            empty={tr('لا توجد تشغيلات')}
            row={(l) => [
              <span key="i">{names.item(l.itemId)}</span>,
              <span key="w">{names.warehouse(l.warehouseId)}</span>,
              l.lotCode,
              formatQty(l.qty),
              formatDate(l.expiryDate),
            ]}
          />
        ) : null}
        {tab === 'low' ? (
          <Table<Low>
            path="/v1/inventory/reports/low-stock"
            head={[tr('الصنف'), tr('الرصيد'), tr('حد الطلب')]}
            empty={tr('لا توجد أصناف تحت حد الطلب')}
            row={(r) => [
              <span key="i">{byId.has(r.itemId) ? names.item(r.itemId) : r.sku}</span>,
              formatQty(r.qty),
              formatQty(r.reorderLevel),
            ]}
          />
        ) : null}
        {tab === 'slow' && validDays ? (
          <Table<Slow>
            path={`/v1/inventory/reports/slow-moving?days=${days}`}
            head={[tr('الصنف'), tr('المستودع'), tr('الكمية'), tr('القيمة'), tr('آخر صرف')]}
            empty={tr('لا يوجد مخزون راكد')}
            row={(r) => [
              <span key="i">{names.item(r.itemId)}</span>,
              <span key="w">{names.warehouse(r.warehouseId)}</span>,
              formatQty(r.qty),
              formatAmount(r.value),
              r.lastOut ? formatDate(r.lastOut) : tr('لم يُصرف'),
            ]}
          />
        ) : null}
      </section>
    </>
  );
}
