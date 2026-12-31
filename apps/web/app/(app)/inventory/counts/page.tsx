'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  COUNT_STATUS,
  ItemFinder,
  itemLabel,
  offsetChoices,
  useItems,
  useLoad,
  useOffsetAccounts,
  type Warehouse,
  inventoryMessage,
} from '../../../../components/inventory/common';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

interface Row {
  id: string;
  warehouseId: string;
  date: string;
  status: keyof typeof COUNT_STATUS;
  adjustmentId: string | null;
}

function StartDialog({ warehouses, onClose }: { warehouses: Warehouse[]; onClose: () => void }) {
  const router = useRouter();
  const accounts = useOffsetAccounts();
  const { byId, search } = useItems();
  const [warehouseId, setWarehouseId] = useState('');
  const [date, setDate] = useState(today());
  const [accountId, setAccountId] = useState('');
  const [memo, setMemo] = useState('');
  const [partial, setPartial] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [aisle, setAisle] = useState('');
  const [shelf, setShelf] = useState('');
  const places = useLoad<{ aisle: string; shelf: string }[]>(
    warehouseId ? `/v1/inventory/storage-locations?warehouseId=${warehouseId}` : null,
  );
  const aisles = [...new Set((places.data ?? []).map((l) => l.aisle))];
  const shelves = [
    ...new Set((places.data ?? []).filter((l) => l.aisle === aisle && l.shelf).map((l) => l.shelf)),
  ];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid =
    !!warehouseId &&
    !!accountId &&
    !!date &&
    (!partial || !!aisle || (picked.length > 0 && picked.length <= 500));

  async function start(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>('/v1/inventory/counts', {
        method: 'POST',
        body: {
          warehouseId,
          date,
          offsetAccountId: accountId,
          memo: memo.trim() || undefined,
          itemIds: partial && !aisle ? picked : undefined,
          location: partial && aisle ? { aisle, shelf: shelf || undefined } : undefined,
        },
      });
      router.push(`/inventory/counts/${r.id}`);
    } catch (err) {
      setError(inventoryMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('بدء جرد')}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="count-form"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
          >
            {tr('بدء الجرد')}
          </button>
        </>
      }
    >
      <form id="count-form" onSubmit={start} style={{ display: 'grid', gap: 12 }}>
        {(error ?? accounts.error) ? <Alert tone="bad" title={error ?? accounts.error!} /> : null}
        <SelectField
          label={tr('المستودع')}
          value={warehouseId}
          onChange={(e) => {
            setWarehouseId(e.target.value);
            setAisle('');
            setShelf('');
          }}
        >
          <option value="">{tr('اختر مستودعًا')}</option>
          {warehouses
            .filter((w) => w.isActive)
            .map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} {w.nameAr}
              </option>
            ))}
        </SelectField>
        <Field
          label={tr('تاريخ الجرد')}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <SelectField
          label={tr('حساب فروق الجرد')}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <option value="">{tr('اختر حسابًا')}</option>
          {offsetChoices(accounts.data).map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} {a.nameAr}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('البيان')}
          value={memo}
          maxLength={500}
          onChange={(e) => setMemo(e.target.value)}
        />
        <label className="t-check">
          <input type="checkbox" checked={partial} onChange={(e) => setPartial(e.target.checked)} />
          {tr('جرد جزئي لأصناف محددة')}
        </label>
        {partial && aisles.length > 0 ? (
          <div className="t-row" style={{ flexWrap: 'wrap' }}>
            <SelectField
              label={tr('جرد ممر')}
              value={aisle}
              onChange={(e) => {
                setAisle(e.target.value);
                setShelf('');
              }}
            >
              <option value="">{tr('أصناف أختارها')}</option>
              {aisles.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </SelectField>
            {shelves.length > 0 ? (
              <SelectField
                label={tr('الرف')}
                value={shelf}
                onChange={(e) => setShelf(e.target.value)}
              >
                <option value="">{tr('كل الأرفف')}</option>
                {shelves.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </SelectField>
            ) : null}
          </div>
        ) : null}
        {partial && !aisle ? (
          <>
            <ItemFinder
              search={search}
              onPick={(i) => setPicked((p) => (p.includes(i.id) ? p : [...p, i.id]))}
            />
            <div className="t-row" style={{ flexWrap: 'wrap' }}>
              {picked.map((id) => {
                const i = byId.get(id);
                return (
                  <button
                    key={id}
                    type="button"
                    className="t-btn t-btn-secondary t-btn-sm"
                    aria-label={tr('إزالة {nameAr}', { nameAr: i?.nameAr ?? id })}
                    onClick={() => setPicked((p) => p.filter((x) => x !== id))}
                  >
                    {i ? itemLabel(i) : id} ×
                  </button>
                );
              })}
            </div>
          </>
        ) : null}
      </form>
    </Dialog>
  );
}

export default function CountsPage() {
  const { access } = useSession();
  const { data: rows, error } = useLoad<Row[]>('/v1/inventory/counts');
  const warehouses = useLoad<Warehouse[]>('/v1/inventory/warehouses');
  const [starting, setStarting] = useState(false);
  const whName = new Map((warehouses.data ?? []).map((w) => [w.id, w.nameAr]));

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الجرد الفعلي')}</h1>
          <p className="t-muted">
            {rows ? tr('{n} جردًا', { n: rows.length }, rows.length === 1 ? 'one' : undefined) : ' '}
          </p>
        </div>
        {can(access, 'inventory.counts.manage') ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setStarting(true)}>
              {tr('جرد جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {(error ?? warehouses.error) ? <Alert tone="bad" title={error ?? warehouses.error!} /> : null}
      <section className="t-panel">
        {!rows ? (
          error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title={tr('لا يوجد جرد بعد')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('المستودع')}</th>
                  <th>{tr('الحالة')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={`/inventory/counts/${r.id}`}>{formatDate(r.date)}</Link>
                    </td>
                    <td>{whName.get(r.warehouseId) ?? ''}</td>
                    <td>
                      <span className={`t-badge ${COUNT_STATUS[r.status].tone}`}>
                        {tr(COUNT_STATUS[r.status].text)}
                      </span>
                    </td>
                    <td>
                      {r.adjustmentId ? (
                        <Link href={`/inventory/adjustments/${r.adjustmentId}`}>
                          {tr('تسوية الفروق')}
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {starting ? (
        <StartDialog warehouses={warehouses.data ?? []} onClose={() => setStarting(false)} />
      ) : null}
    </>
  );
}
