'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { MNT, useMntAccess, type EquipmentRow } from '../../../../components/maintenance/data';
import { EquipmentDialog } from '../../../../components/maintenance/equipment-dialog';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Segments } from '../../../../components/sales/common';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { MAINTENANCE_ERRORS } from '../../../../lib/messages/maintenance';
import { tr } from '../../../../lib/i18n';

type Tab = '' | 'true' | 'false';
const TABS: [Tab, string][] = [
  ['true', 'في الخدمة'],
  ['false', 'خارج الخدمة'],
  ['', 'الكل'],
];

export default function EquipmentPage() {
  const router = useRouter();
  const { may } = useMntAccess();
  const manage = may('equipment.manage');
  const [active, setActive] = useState<Tab>('true');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const params = new URLSearchParams({ limit: '200' });
  if (active) params.set('active', active);
  if (search) params.set('q', search);
  const query = params.toString();
  const list = useLoad(
    async () => ({ query, rows: await api<EquipmentRow[]>(`${MNT}/equipment?${query}`) }),
    query,
    MAINTENANCE_ERRORS,
  );
  const [adding, setAdding] = useState(false);
  const rows = list.data?.query === query ? list.data.rows : null;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('المعدات')}</h1>
          <p className="t-muted">{tr('معدات الشركة التي تتابع أعطالها وصيانتها.')}</p>
        </div>
        {manage ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
              {tr('معدة جديدة')}
            </button>
          </div>
        ) : null}
      </div>
      <div className="t-row" style={{ flexWrap: 'wrap' }}>
        <Segments<Tab>
          label={tr('الحالة')}
          value={active}
          onChange={setActive}
          options={TABS.map(([k, text]) => [k, tr(text)])}
        />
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
            search || active !== 'true' ? (
              <Empty title={tr('لا توجد معدات مطابقة')} icon="info" />
            ) : (
              <Empty title={tr('لا توجد معدات بعد')} icon="info">
                {manage
                  ? tr('أضف أول معدة لتسجيل أعطالها وصيانتها.')
                  : tr('ستظهر هنا المعدات عند إضافتها.')}
              </Empty>
            )
          ) : (
            <ul className="t-list">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link href={`/maintenance/equipment/${r.id}`} className="t-list-row mnt-row">
                    <span className="mnt-main">
                      <b>{r.name}</b>
                      <span className="t-muted" style={{ display: 'block' }}>
                        <span className="t-num">{r.code}</span> · {r.branch.name}
                        {r.location ? ` · ${r.location}` : ''}
                        {r.category ? ` · ${r.category}` : ''}
                      </span>
                    </span>
                    <span className="t-row mnt-side">
                      {r.nextDue ? (
                        <span className="t-muted">
                          {tr('الصيانة القادمة')}{' '}
                          <span className="t-num">{formatDate(r.nextDue)}</span>
                        </span>
                      ) : null}
                      {r.openOrders ? (
                        <span className="t-badge is-info">
                          {tr('أوامر مفتوحة: {n}', { n: r.openOrders })}
                        </span>
                      ) : null}
                      {r.isDown ? (
                        <span className="t-badge is-bad">{tr('المعدة متوقفة')}</span>
                      ) : null}
                      {r.isActive ? null : <span className="t-badge">{tr('خارج الخدمة')}</span>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {adding ? (
        <EquipmentDialog
          onClose={() => setAdding(false)}
          onSaved={(id) => router.push(`/maintenance/equipment/${id}`)}
        />
      ) : null}
    </>
  );
}
