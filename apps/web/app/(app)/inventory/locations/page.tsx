'use client';

import { useState } from 'react';
import {
  inventoryMessage,
  ItemFinder,
  useItems,
  useLoad,
  type Warehouse,
} from '../../../../components/inventory/common';
import { Alert, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Place {
  itemId: string;
  sku: string;
  nameAr: string;
  aisle: string;
  shelf: string;
}

export default function LocationsPage() {
  const { access } = useSession();
  const warehouses = useLoad<Warehouse[]>('/v1/inventory/warehouses');
  const [picked, setPicked] = useState('');
  const warehouseId = picked || warehouses.data?.find((w) => w.isActive)?.id || '';
  const places = useLoad<Place[]>(
    warehouseId ? `/v1/inventory/storage-locations?warehouseId=${warehouseId}` : null,
  );
  const { search } = useItems();
  const [aisle, setAisle] = useState('');
  const [shelf, setShelf] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const manage = can(access, 'inventory.counts.manage');

  async function save(itemId: string, to: { aisle: string; shelf: string }) {
    setBusy(true);
    setError(null);
    try {
      await api('/v1/inventory/storage-locations', {
        method: 'PUT',
        body: { warehouseId, rows: [{ itemId, ...to }] },
      });
      await places.reload();
    } catch (err) {
      setError(inventoryMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const q = filter.trim().toLowerCase();
  const rows = (places.data ?? []).filter(
    (p) => !q || `${p.sku} ${p.nameAr} ${p.aisle} ${p.shelf}`.toLowerCase().includes(q),
  );
  const failed = error ?? warehouses.error ?? places.error;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('أماكن التخزين')}</h1>
          <p className="t-muted">{tr('الممر والرف لكل صنف في المستودع، ويمكن الجرد بها.')}</p>
        </div>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      <section className="t-panel">
        <div className="t-panel-b t-row" style={{ flexWrap: 'wrap' }}>
          <SelectField
            label={tr('المستودع')}
            value={warehouseId}
            onChange={(e) => setPicked(e.target.value)}
          >
            {(warehouses.data ?? [])
              .filter((w) => w.isActive)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} {w.nameAr}
                </option>
              ))}
          </SelectField>
          {manage ? (
            <>
              <Field
                label={tr('الممر')}
                value={aisle}
                maxLength={20}
                onChange={(e) => setAisle(e.target.value)}
              />
              <Field
                label={tr('الرف')}
                value={shelf}
                maxLength={20}
                onChange={(e) => setShelf(e.target.value)}
              />
            </>
          ) : null}
        </div>
        {manage && warehouseId ? (
          <div className="t-panel-b">
            {aisle.trim() ? (
              <ItemFinder
                search={search}
                onPick={(i) => void save(i.id, { aisle: aisle.trim(), shelf: shelf.trim() })}
              />
            ) : (
              <p className="t-muted">{tr('اكتب الممر والرف، ثم أضف الأصناف الموجودة عليه.')}</p>
            )}
          </div>
        ) : null}
      </section>
      <section className="t-panel">
        <div className="t-panel-h">
          <input
            className="t-input"
            style={{ flex: 1, minWidth: 200 }}
            aria-label={tr('تصفية الأسطر')}
            placeholder={tr('الصنف أو الممر أو الرف')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        {warehouseId && !places.data ? (
          places.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title={tr('لا توجد أصناف لها مكان في هذا المستودع')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الممر')}</th>
                  <th>{tr('الرف')}</th>
                  <th>{tr('الصنف')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.itemId}>
                    <td>{p.aisle}</td>
                    <td>{p.shelf || '—'}</td>
                    <td>
                      {p.sku} {p.nameAr}
                    </td>
                    {manage ? (
                      <td>
                        <button
                          type="button"
                          className="t-btn t-btn-danger-quiet t-btn-sm"
                          disabled={busy}
                          aria-label={tr('إزالة {nameAr}', { nameAr: p.nameAr })}
                          onClick={() => void save(p.itemId, { aisle: '', shelf: '' })}
                        >
                          {tr('إزالة')}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
