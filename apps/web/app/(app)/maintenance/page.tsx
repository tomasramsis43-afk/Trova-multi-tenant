'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  MNT,
  OrderList,
  useMntAccess,
  type Options,
  type OrderRow,
} from '../../../components/maintenance/data';
import { mayReceive, QuickReceive } from '../../../components/journey/quick-receive';
import { ReportDialog } from '../../../components/maintenance/report-dialog';
import { Pending, useLoad } from '../../../components/purchases/common';
import { Segments } from '../../../components/sales/common';
import { Alert, Empty } from '../../../components/ui';
import { api } from '../../../lib/api';
import { journeyOf } from '../../../lib/journey';
import { MAINTENANCE_ERRORS } from '../../../lib/messages/maintenance';
import { useSession } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

type Tab = '' | 'active' | 'done' | 'cancelled';
const TABS: [Tab, string][] = [
  ['active', 'نشطة'],
  ['done', 'منتهية'],
  ['cancelled', 'ملغاة'],
  ['', 'الكل'],
];

export default function MaintenanceOrdersPage() {
  const router = useRouter();
  const { may, mayReport } = useMntAccess();
  const [status, setStatus] = useState<Tab>('active');
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const params = new URLSearchParams({ limit: '200' });
  if (status) params.set('status', status);
  if (mine) params.set('mine', 'true');
  if (search) params.set('q', search);
  const query = params.toString();
  const list = useLoad(
    async () => ({ query, rows: await api<OrderRow[]>(`${MNT}/orders?${query}`) }),
    query,
    MAINTENANCE_ERRORS,
  );
  const options = useLoad(() => api<Options>(`${MNT}/options`), '', MAINTENANCE_ERRORS);
  const [reporting, setReporting] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const { access } = useSession();
  // A repair shop takes devices in from customers; others report their own equipment.
  const shop = journeyOf(access.company.sector)?.kind === 'service' && mayReceive(access);
  const rows = list.data?.query === query ? list.data.rows : null;
  const noEquipment = options.data !== null && options.data.equipment.length === 0;

  return (
    <>
      <div className="t-ph">
        <h1>{tr('أوامر الصيانة')}</h1>
        {shop || mayReport ? (
          <div className="t-row t-push">
            {shop ? (
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={() => setReceiving(true)}
              >
                {tr('استلام جهاز')}
              </button>
            ) : null}
            {mayReport ? (
              <button
                type="button"
                className={`t-btn ${shop ? 't-btn-secondary' : 't-btn-primary'}`}
                onClick={() => setReporting(true)}
              >
                {tr('الإبلاغ عن عطل')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="t-row" style={{ flexWrap: 'wrap' }}>
        <Segments<Tab>
          label={tr('الحالة')}
          value={status}
          onChange={setStatus}
          options={TABS.map(([k, text]) => [k, tr(text)])}
        />
        <label className="t-check">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          {tr('المسندة إليّ')}
        </label>
      </div>
      <input
        className="t-input"
        style={{ maxWidth: 360 }}
        type="search"
        aria-label={tr('بحث')}
        placeholder={tr('بحث بالرقم أو العنوان أو المعدة')}
        maxLength={100}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {list.error && rows ? <Alert tone="bad" title={list.error} /> : null}
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {rows.length ? (
            <OrderList rows={rows} />
          ) : search || mine || status !== 'active' ? (
            <Empty title={tr('لا توجد أوامر مطابقة')} icon="info" />
          ) : noEquipment ? (
            <Empty title={tr('ابدأ بأول معدة')} icon="info">
              {tr('أمر الصيانة يُسجل على معدة من معدات الشركة.')}{' '}
              {may('equipment.manage') ? (
                <Link href="/maintenance/equipment">{tr('أضف أول معدة')}</Link>
              ) : (
                tr('اطلب ممن يدير المعدات إضافتها.')
              )}
            </Empty>
          ) : (
            <Empty title={tr('لا توجد أوامر صيانة نشطة')}>
              {tr('ستظهر هنا البلاغات والصيانة المستحقة.')}
            </Empty>
          )}
        </section>
      )}
      {receiving ? <QuickReceive onClose={() => setReceiving(false)} /> : null}
      {reporting ? (
        <ReportDialog
          onClose={() => setReporting(false)}
          onSaved={(id) => router.push(`/maintenance/orders/${id}`)}
        />
      ) : null}
    </>
  );
}
