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
  type Account,
  type Warehouse,
} from '../../../../components/inventory/common';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Row {
  id: string;
  warehouseId: string;
  date: string;
  status: keyof typeof COUNT_STATUS;
  adjustmentId: string | null;
}

function StartDialog({ warehouses, onClose }: { warehouses: Warehouse[]; onClose: () => void }) {
  const router = useRouter();
  const accounts = useLoad<Account[]>('/v1/accounting/accounts');
  const { byId, search } = useItems();
  const [warehouseId, setWarehouseId] = useState('');
  const [date, setDate] = useState(today());
  const [accountId, setAccountId] = useState('');
  const [memo, setMemo] = useState('');
  const [partial, setPartial] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid =
    !!warehouseId &&
    !!accountId &&
    !!date &&
    (!partial || (picked.length > 0 && picked.length <= 500));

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
          itemIds: partial ? picked : undefined,
        },
      });
      router.push(`/inventory/counts/${r.id}`);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="بدء جرد"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            إلغاء
          </button>
          <button
            type="submit"
            form="count-form"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
          >
            بدء الجرد
          </button>
        </>
      }
    >
      <form id="count-form" onSubmit={start} style={{ display: 'grid', gap: 12 }}>
        {(error ?? accounts.error) ? <Alert tone="bad" title={error ?? accounts.error!} /> : null}
        <SelectField
          label="المستودع"
          value={warehouseId}
          onChange={(e) => setWarehouseId(e.target.value)}
        >
          <option value="">اختر مستودعًا</option>
          {warehouses
            .filter((w) => w.isActive)
            .map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} {w.nameAr}
              </option>
            ))}
        </SelectField>
        <Field
          label="تاريخ الجرد"
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <SelectField
          label="حساب فروق الجرد"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <option value="">اختر حسابًا</option>
          {offsetChoices(accounts.data).map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} {a.nameAr}
            </option>
          ))}
        </SelectField>
        <Field
          label="البيان"
          value={memo}
          maxLength={500}
          onChange={(e) => setMemo(e.target.value)}
        />
        <label className="t-check">
          <input type="checkbox" checked={partial} onChange={(e) => setPartial(e.target.checked)} />
          جرد جزئي لأصناف محددة
        </label>
        {partial ? (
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
                    aria-label={`إزالة ${i?.nameAr ?? id}`}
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
          <h1>الجرد الفعلي</h1>
          <p className="t-muted">{rows ? `${rows.length} جردًا` : ' '}</p>
        </div>
        {can(access, 'inventory.counts.manage') ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setStarting(true)}>
              جرد جديد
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
          <Empty title="لا يوجد جرد بعد" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>التاريخ</th>
                  <th>المستودع</th>
                  <th>الحالة</th>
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
                        {COUNT_STATUS[r.status].text}
                      </span>
                    </td>
                    <td>
                      {r.adjustmentId ? (
                        <Link href={`/inventory/adjustments/${r.adjustmentId}`}>تسوية الفروق</Link>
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
