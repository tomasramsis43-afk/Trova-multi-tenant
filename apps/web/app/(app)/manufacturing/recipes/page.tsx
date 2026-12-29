'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  KIND,
  MFG,
  qty,
  useMfgAccess,
  type RecipeRow,
} from '../../../../components/manufacturing/data';
import { money, Pending, StatusBadge, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount } from '../../../../lib/format';
import { MANUFACTURING_ERRORS } from '../../../../lib/messages/manufacturing';
import { tr } from '../../../../lib/i18n';

export default function RecipesPage() {
  const { access, may } = useMfgAccess();
  const manage = may('recipes.manage');
  const costs = may('costs.view');
  const currency = access.company.baseCurrency;
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const query = new URLSearchParams(search ? { q: search } : {}).toString();
  const list = useLoad(
    async () => ({
      query,
      rows: await api<RecipeRow[]>(`${MFG}/recipes${query ? `?${query}` : ''}`),
    }),
    query,
    MANUFACTURING_ERRORS,
  );
  const rows = list.data?.query === query ? list.data.rows : null;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('قوائم المكونات')}</h1>
          <p className="t-muted">{tr('مكونات كل منتج أو طبق.')}</p>
        </div>
        {manage ? (
          <div className="t-row t-push">
            <Link href="/manufacturing/recipes/new" className="t-btn t-btn-primary">
              {tr('قائمة مكونات جديدة')}
            </Link>
          </div>
        ) : null}
      </div>
      <input
        className="t-input"
        style={{ maxWidth: 360 }}
        type="search"
        aria-label={tr('بحث')}
        placeholder={tr('بحث بالاسم أو الرمز')}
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
            search ? (
              <Empty title={tr('لا توجد قوائم مكونات مطابقة')} icon="info" />
            ) : (
              <Empty title={tr('لا توجد قوائم مكونات بعد')} icon="info">
                {manage
                  ? tr('أضف قائمة مكونات لمنتج تصنعه، أو لطبق تُخصم مكوناته عند بيعه.')
                  : tr('ستظهر هنا قوائم المكونات عند إضافتها.')}
              </Empty>
            )
          ) : (
            <ul className="t-list">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link href={`/manufacturing/recipes/${r.id}`} className="t-list-row mfg-row">
                    <span className="mfg-main">
                      <b>{r.item.nameAr}</b>
                      <span className="t-muted" style={{ display: 'block' }}>
                        <span className="t-num">{r.item.sku}</span> · {qty(r.outputQty)}{' '}
                        {r.item.baseUnit} ·{' '}
                        {tr(
                          '{n} مكونات',
                          { n: r.lineCount },
                          r.lineCount === 1 ? 'one' : undefined,
                        )}
                      </span>
                    </span>
                    <span className="t-row" style={{ justifyContent: 'flex-end' }}>
                      {costs && r.unitCost !== null ? (
                        <span>
                          {tr('تكلفة الوحدة')}{' '}
                          <span className="t-num">{money(r.unitCost, currency)}</span>
                        </span>
                      ) : null}
                      {r.item.salePrice !== null ? (
                        <span>
                          {tr('السعر قبل الضريبة')}{' '}
                          <span className="t-num">{money(r.item.salePrice, currency)}</span>
                        </span>
                      ) : null}
                      {costs && r.margin !== null ? (
                        <span>
                          {tr('الهامش')} <span className="t-num">{formatAmount(r.margin, 2)}%</span>
                        </span>
                      ) : null}
                      {costs && r.missingCost ? (
                        <span className="t-badge is-warn">
                          {tr('تكلفة بعض المكونات غير معروفة')}
                        </span>
                      ) : null}
                      {r.isActive ? null : <span className="t-badge">{tr('موقوفة')}</span>}
                      <StatusBadge status={r.kind} of={KIND} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
