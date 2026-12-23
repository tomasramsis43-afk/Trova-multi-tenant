'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  MFG,
  qty,
  useMfgAccess,
  type Options,
  type Requirement,
} from '../../../../components/manufacturing/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { MANUFACTURING_ERRORS } from '../../../../lib/messages/manufacturing';
import { can } from '../../../../lib/nav';

export default function RequirementsPage() {
  const { access } = useMfgAccess();
  const [warehouseId, setWarehouseId] = useState('');
  const options = useLoad(() => api<Options>(`${MFG}/options`), '', MANUFACTURING_ERRORS);
  const list = useLoad(
    async () => ({
      warehouseId,
      rows: await api<Requirement[]>(
        `${MFG}/requirements${warehouseId ? `?warehouseId=${warehouseId}` : ''}`,
      ),
    }),
    warehouseId,
    MANUFACTURING_ERRORS,
  );
  const rows = list.data?.warehouseId === warehouseId ? list.data.rows : null;
  const buys = access.modules.includes('purchases') && can(access, 'purchases.orders.view');

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>احتياج الخامات</h1>
          <p className="t-muted">ما تحتاجه أوامر الإنتاج المخططة، والناقص أولًا.</p>
        </div>
        {buys ? (
          <div className="t-row t-push">
            <Link href="/purchases/orders" className="t-btn t-btn-secondary">
              أوامر الشراء
            </Link>
          </div>
        ) : null}
      </div>
      {(options.data?.warehouses.length ?? 0) > 1 ? (
        <div style={{ maxWidth: 360 }}>
          <SelectField
            label="المستودع"
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
          >
            <option value="">كل المستودعات</option>
            {options.data!.warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SelectField>
        </div>
      ) : null}
      {list.error && rows ? <Alert tone="bad" title={list.error} /> : null}
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {rows.length === 0 ? (
            <Empty title="لا توجد أوامر مخططة تحتاج خامات" />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>المادة</th>
                    <th>المستودع</th>
                    <th className="n">المطلوب</th>
                    <th className="n">المتاح</th>
                    <th className="n">الناقص</th>
                    <th className="n">الأوامر</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.itemId}:${r.warehouse.id}`}>
                      <td style={{ minWidth: 150 }}>
                        {r.nameAr} <span className="t-muted">({r.baseUnit})</span>
                      </td>
                      <td>{r.warehouse.name}</td>
                      <td className="n t-num">{qty(r.required)}</td>
                      <td className="n t-num">{qty(r.onHand)}</td>
                      <td className="n">
                        {/[1-9]/.test(r.short) ? (
                          <span className="t-badge is-bad">{qty(r.short)}</span>
                        ) : null}
                      </td>
                      <td className="n t-num">{r.orders}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}
