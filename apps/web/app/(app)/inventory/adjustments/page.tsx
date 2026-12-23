'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  ADJ_KIND,
  ADJ_STATUS,
  useLoad,
  type Warehouse,
} from '../../../../components/inventory/common';
import { Alert, Empty, Loading, SelectField } from '../../../../components/ui';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { api } from '../../../../lib/api';

interface Row {
  id: string;
  number: string | null;
  kind: keyof typeof ADJ_KIND;
  status: keyof typeof ADJ_STATUS;
  date: string;
  warehouseId: string;
  memo: string | null;
  lineCount: number;
}

export default function AdjustmentsPage() {
  const { access } = useSession();
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const query = new URLSearchParams({ limit: '200' });
  if (status) query.set('status', status);
  if (kind) query.set('kind', kind);
  if (warehouseId) query.set('warehouseId', warehouseId);
  const path = `/v1/inventory/adjustments?${query}`;
  const { data, error } = useLoad<Row[]>(path);
  const older = useMore(data, (offset) => api<Row[]>(`${path}&offset=${offset}`));
  const rows = older.rows;
  const warehouses = useLoad<Warehouse[]>('/v1/inventory/warehouses');
  const whName = new Map((warehouses.data ?? []).map((w) => [w.id, w.nameAr]));

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>تسويات المخزون</h1>
          <p className="t-muted">
            {rows ? `${rows.length}${older.hasMore ? '+' : ''} مستندًا` : ' '}
          </p>
        </div>
        {can(access, 'inventory.adjustments.create') ? (
          <div className="t-row t-push">
            <Link href="/inventory/adjustments/new" className="t-btn t-btn-primary">
              تسوية جديدة
            </Link>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h t-row" style={{ flexWrap: 'wrap' }}>
          <SelectField label="الحالة" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">كل الحالات</option>
            {Object.entries(ADJ_STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.text}
              </option>
            ))}
          </SelectField>
          <SelectField label="النوع" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">كل الأنواع</option>
            {Object.entries(ADJ_KIND).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="المستودع"
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
          >
            <option value="">كل المستودعات</option>
            {(warehouses.data ?? []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.nameAr}
              </option>
            ))}
          </SelectField>
        </div>
        {!rows ? (
          error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title="لا توجد تسويات" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرقم</th>
                  <th>التاريخ</th>
                  <th>النوع</th>
                  <th>المستودع</th>
                  <th className="n">الأسطر</th>
                  <th>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={`/inventory/adjustments/${r.id}`}>{r.number ?? 'مسودة'}</Link>
                      {r.memo ? <span className="t-sub">{r.memo}</span> : null}
                    </td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>{ADJ_KIND[r.kind]}</td>
                    <td>{whName.get(r.warehouseId) ?? ''}</td>
                    <td className="n t-num">{r.lineCount}</td>
                    <td>
                      <span className={`t-badge ${ADJ_STATUS[r.status].tone}`}>
                        {ADJ_STATUS[r.status].text}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
    </>
  );
}
