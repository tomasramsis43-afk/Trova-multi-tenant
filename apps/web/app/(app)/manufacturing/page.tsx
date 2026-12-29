'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  MFG,
  ORDER_STATUS,
  qty,
  useMfgAccess,
  type Options,
  type OrderRow,
  type OrderStatus,
} from '../../../components/manufacturing/data';
import { QuickOrder } from '../../../components/journey/quick-order';
import { OrderDialog } from '../../../components/manufacturing/order-dialog';
import { money, Pending, StatusBadge, useLoad } from '../../../components/purchases/common';
import { Segments } from '../../../components/sales/common';
import { Alert, Empty } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate } from '../../../lib/format';
import { journeyOf } from '../../../lib/journey';
import { MANUFACTURING_ERRORS } from '../../../lib/messages/manufacturing';
import { tr } from '../../../lib/i18n';

const TABS: ['' | OrderStatus, string][] = [
  ['', 'الكل'],
  ['planned', 'مخططة'],
  ['in_progress', 'قيد التنفيذ'],
  ['done', 'منتهية'],
  ['cancelled', 'ملغاة'],
  ['reversed', 'معكوسة'],
];

export default function ProductionOrdersPage() {
  const router = useRouter();
  const { access, may } = useMfgAccess();
  const manage = may('orders.manage');
  const [status, setStatus] = useState<'' | OrderStatus>('');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const params = new URLSearchParams({ limit: '200' });
  if (status) params.set('status', status);
  if (search) params.set('q', search);
  const query = params.toString();
  const list = useLoad(
    async () => ({ query, rows: await api<OrderRow[]>(`${MFG}/orders?${query}`) }),
    query,
    MANUFACTURING_ERRORS,
  );
  const options = useLoad(() => api<Options>(`${MFG}/options`), '', MANUFACTURING_ERRORS);
  const [creating, setCreating] = useState(false);
  const [full, setFull] = useState(false);
  const rows = list.data?.query === query ? list.data.rows : null;
  const costs = rows?.some((r) => r.productCost !== null) ?? false;
  const noRecipe = options.data !== null && options.data.products.length === 0;

  return (
    <>
      <div className="t-ph">
        <h1>{tr('أوامر الإنتاج')}</h1>
        <div className="t-row t-push">
          {may('recipes.view') ? (
            <Link href="/manufacturing/recipes" className="t-btn t-btn-secondary">
              {tr('قوائم المكونات')}
            </Link>
          ) : null}
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setCreating(true)}>
              {tr('أمر إنتاج جديد')}
            </button>
          ) : null}
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <Segments<'' | OrderStatus>
          label={tr('الحالة')}
          value={status}
          onChange={setStatus}
          options={TABS.map(([k, text]) => [k, tr(text)])}
        />
      </div>
      <input
        className="t-input"
        style={{ maxWidth: 360 }}
        type="search"
        aria-label={tr('بحث')}
        placeholder={tr('بحث برقم الأمر أو المنتج')}
        maxLength={100}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {list.error && rows ? <Alert tone="bad" title={list.error} /> : null}
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {rows.length === 0 ? (
            search || status ? (
              <Empty title={tr('لا توجد أوامر مطابقة')} icon="info" />
            ) : noRecipe ? (
              <Empty title={tr('ابدأ بأول قائمة مكونات')} icon="info">
                {tr('يحتاج أمر الإنتاج إلى قائمة مكونات تحدد المواد الخام للمنتج.')}{' '}
                {may('recipes.manage') ? (
                  <Link href="/manufacturing/recipes/new">{tr('أنشئ أول قائمة مكونات')}</Link>
                ) : (
                  tr('اطلب ممن يدير قوائم المكونات إضافتها.')
                )}
              </Empty>
            ) : (
              <Empty title={tr('لا توجد أوامر إنتاج بعد')} icon="info">
                {manage ? tr('أنشئ أمرًا لتخطيط أول دفعة.') : tr('ستظهر هنا الأوامر عند إنشائها.')}
              </Empty>
            )
          ) : (
            <ul className="t-list">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link href={`/manufacturing/orders/${r.id}`} className="t-list-row mfg-row">
                    <span className="mfg-main">
                      <b>{r.item.nameAr}</b>
                      <span className="t-muted" style={{ display: 'block' }}>
                        <span className="t-num">{r.number}</span> ·{' '}
                        <span className="t-num">{formatDate(r.plannedDate)}</span>
                      </span>
                    </span>
                    <span className="t-row" style={{ justifyContent: 'flex-end' }}>
                      <span>
                        <span className="t-num">{qty(r.producedQty ?? r.plannedQty)}</span>{' '}
                        {r.item.baseUnit}
                      </span>
                      {costs && r.productCost !== null ? (
                        <span className="t-num">
                          {money(r.productCost, access.company.baseCurrency)}
                        </span>
                      ) : null}
                      {r.short ? <span className="t-badge is-warn">{tr('مواد ناقصة')}</span> : null}
                      <StatusBadge status={r.status} of={ORDER_STATUS} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {creating &&
      !full &&
      journeyOf(access.company.sector)?.kind === 'factory' &&
      may('recipes.view') ? (
        <QuickOrder onClose={() => setCreating(false)} onMore={() => setFull(true)} />
      ) : creating ? (
        <OrderDialog
          onClose={() => {
            setCreating(false);
            setFull(false);
          }}
          onSaved={(id) => router.push(`/manufacturing/orders/${id}`)}
        />
      ) : null}
    </>
  );
}
