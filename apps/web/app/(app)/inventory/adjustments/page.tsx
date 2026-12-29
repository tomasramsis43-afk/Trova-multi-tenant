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
import { tr } from '../../../../lib/i18n';

interface Row {
  id: string;
  number: string | null;
  kind: keyof typeof ADJ_KIND;
  status: keyof typeof ADJ_STATUS;
  date: string;
  warehouseId: string;
  memo: string | null;
  lineCount: number;
  reversed?: boolean;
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
          <h1>{tr('تسويات المخزون')}</h1>
          <p className="t-muted">
            {rows
              ? tr(
                  '{n}{value} مستندًا',
                  { n: rows.length, value: older.hasMore ? '+' : '' },
                  rows.length === 1 ? 'one' : undefined,
                )
              : ' '}
          </p>
        </div>
        {can(access, 'inventory.adjustments.create') ? (
          <div className="t-row t-push">
            <Link href="/inventory/adjustments/new" className="t-btn t-btn-primary">
              {tr('تسوية جديدة')}
            </Link>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h t-row" style={{ flexWrap: 'wrap' }}>
          <SelectField
            label={tr('الحالة')}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">{tr('كل الحالات')}</option>
            {Object.entries(ADJ_STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v.text)}
              </option>
            ))}
          </SelectField>
          <SelectField label={tr('النوع')} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">{tr('كل الأنواع')}</option>
            {Object.entries(ADJ_KIND).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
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
          <Empty title={tr('لا توجد تسويات')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('النوع')}</th>
                  <th>{tr('المستودع')}</th>
                  <th className="n">{tr('الأسطر')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={`/inventory/adjustments/${r.id}`}>{r.number ?? tr('مسودة')}</Link>
                      {r.memo ? <span className="t-sub">{r.memo}</span> : null}
                    </td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>{tr(ADJ_KIND[r.kind])}</td>
                    <td>{whName.get(r.warehouseId) ?? ''}</td>
                    <td className="n t-num">{r.lineCount}</td>
                    <td>
                      <span
                        className={`t-badge ${r.reversed ? 'is-bad' : ADJ_STATUS[r.status].tone}`}
                      >
                        {r.reversed ? tr('معكوسة') : tr(ADJ_STATUS[r.status].text)}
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
