'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { today } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin, offsetAccountOptions, offsetChoices } from '../inventory/common';
import { Messages, useAction, useLoad } from '../sales/common';
import { Field, Loading } from '../ui';
import { tr } from '../../lib/i18n';

const qtyOk = (v: string) => /^\d{1,16}(\.\d{1,4})?$/.test(v) && /[1-9]/.test(v);
const costOk = (v: string) => /^\d{1,14}(\.\d{1,6})?$/.test(v) && /[1-9]/.test(v);

interface Material {
  itemId: string;
  nameAr: string;
  baseUnit: string;
  tracking: string;
}

/**
 * Books what is on hand today as an opening balance against capital. `draft` keeps the document
 * of a try whose answer was lost, so the next one rewrites it instead of adding a second.
 */
export async function bookOpening(
  lines: { itemId: string; qty: string; unitCost: string }[],
  draft: { current: string | null },
): Promise<'posted' | 'pending'> {
  const [warehouses, accounts] = await Promise.all([
    api<{ id: string; isActive?: boolean }[]>('/v1/inventory/warehouses'),
    offsetAccountOptions(),
  ]);
  const warehouse = warehouses.find((w) => w.isActive !== false);
  const equity = offsetChoices(accounts).filter((a) => a.type === 'equity');
  const account = equity.find((a) => a.code === '3101') ?? equity[0];
  if (!warehouse) throw new ApiError(400, 'WAREHOUSE_NOT_FOUND', {});
  if (!account) throw new ApiError(400, 'OFFSET_ACCOUNT_INVALID', {});
  const body = {
    kind: 'opening',
    warehouseId: warehouse.id,
    date: today(),
    offsetAccountId: account.id,
    lines,
  };
  let posted: { status?: string } | null = null;
  try {
    if (draft.current) {
      await api(`/v1/inventory/adjustments/${draft.current}`, { method: 'PUT', body });
    } else {
      draft.current = (
        await api<{ id: string }>('/v1/inventory/adjustments', { method: 'POST', body })
      ).id;
    }
    posted = await api<{ status?: string }>(`/v1/inventory/adjustments/${draft.current}/post`, {
      method: 'POST',
      body: {},
    });
  } catch (err) {
    // Posted or waiting already: the answer of an earlier try was lost.
    if (
      !(err instanceof ApiError) ||
      !['ADJUSTMENT_NOT_DRAFT', 'AWAITING_APPROVAL'].includes(err.code)
    ) {
      // A refused draft is taken away, so that nobody posts it later.
      if (err instanceof ApiError && draft.current) {
        await api(`/v1/inventory/adjustments/${draft.current}`, { method: 'DELETE' }).then(
          () => (draft.current = null),
          () => undefined,
        );
      }
      throw err;
    }
  }
  return posted?.status === 'pending_approval' ? 'pending' : 'posted';
}

/** The materials of the recipes that have nothing on hand yet. */
async function emptyMaterials(): Promise<Material[]> {
  const [recipes, stock] = await Promise.all([
    api<{ id: string }[]>('/v1/manufacturing/recipes'),
    api<{ itemId: string }[]>('/v1/inventory/stock'),
  ]);
  const held = new Set(stock.map((s) => s.itemId));
  const found = new Map<string, Material>();
  for (const r of recipes.slice(0, 20)) {
    const { lines } = await api<{ lines: Material[] }>(`/v1/manufacturing/recipes/${r.id}`);
    for (const l of lines) if (!held.has(l.itemId)) found.set(l.itemId, l);
  }
  // A tracked material needs its batch or serial numbers: the full screen asks for them.
  return [...found.values()].filter((m) => m.tracking === 'none');
}

/** What is in the warehouse today, booked as the opening balance against capital. */
export function QuickStock({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { access } = useSession();
  const list = useLoad(emptyMaterials, access.companyId);
  const mayView = can(access, 'inventory.adjustments.view');
  // A balance already waiting for approval must not be entered a second time.
  const waiting = useLoad(
    async () =>
      mayView
        ? await api<unknown[]>(
            '/v1/inventory/adjustments?kind=opening&status=pending_approval&limit=1',
          ).then(
            (r) => r.length > 0,
            () => false,
          )
        : false,
    access.companyId,
  );
  /** The draft of a try whose answer was lost: the next try rewrites it, never a second one. */
  const draftId = useRef<string | null>(null);
  const [sentForApproval, setSent] = useState(false);
  const [rows, setRows] = useState<Record<string, { qty: string; cost: string }>>({});
  const { busy, error, notice, run } = useAction();

  const materials = list.data ?? [];
  const filled = materials.flatMap((m) => {
    const r = rows[m.itemId];
    return r && (r.qty || r.cost) ? [{ itemId: m.itemId, ...r }] : [];
  });
  const valid = filled.length > 0 && filled.every((r) => qtyOk(r.qty) && costOk(r.cost));
  const may =
    can(access, 'inventory.adjustments.create') && can(access, 'inventory.adjustments.post');

  function save() {
    if (!valid || busy) return;
    void run(async () => {
      const lines = filled.map((r) => ({ itemId: r.itemId, qty: r.qty, unitCost: r.cost }));
      if ((await bookOpening(lines, draftId)) === 'pending') {
        setSent(true);
        return tr('أرسلنا الرصيد للاعتماد، ويظهر بعد الموافقة.');
      }
      onDone();
    });
  }

  const full = (
    <p className="t-hint">
      <Link href="/inventory/adjustments/new">{tr('أدخل الرصيد من شاشة التسويات')}</Link>
    </p>
  );
  if (!may) return full;
  if (!list.data) return list.error ? <Messages error={list.error} /> : <Loading />;

  return (
    <form
      className="t-stack"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Messages error={error} notice={notice} />
      {waiting.data ? <p className="t-muted">{tr('يوجد رصيد افتتاحي بانتظار الاعتماد.')}</p> : null}
      {materials.length === 0 ? (
        <>
          <p>{tr('لكل المواد الخام في قوائم المكونات رصيد.')}</p>
          {full}
        </>
      ) : (
        materials.map((m) => {
          const r = rows[m.itemId] ?? { qty: '', cost: '' };
          const set = (next: Partial<typeof r>) =>
            setRows((all) => ({ ...all, [m.itemId]: { ...r, ...next } }));
          return (
            <div key={m.itemId} className="t-row" role="group" aria-label={m.nameAr}>
              <b style={{ flex: '1 1 100%' }}>
                {m.nameAr} <span className="t-muted">({m.baseUnit})</span>
              </b>
              <Field
                label={tr('الكمية')}
                aria-label={tr('كمية {name}', { name: m.nameAr })}
                inputMode="decimal"
                dir="ltr"
                readOnly={busy}
                value={r.qty}
                onChange={(e) => set({ qty: latin(e.target.value) })}
              />
              <Field
                label={tr('تكلفة الوحدة')}
                aria-label={tr('تكلفة الوحدة من {name}', { name: m.nameAr })}
                inputMode="decimal"
                dir="ltr"
                readOnly={busy}
                value={r.cost}
                onChange={(e) => set({ cost: latin(e.target.value) })}
              />
            </div>
          );
        })
      )}
      <div className="t-row">
        {materials.length ? (
          <button
            type="submit"
            className="t-btn t-btn-primary"
            disabled={busy || !valid || sentForApproval || waiting.data !== false}
          >
            {tr('تسجيل الرصيد')}
          </button>
        ) : null}
        <button type="button" className="t-btn t-btn-ghost" onClick={onCancel}>
          {tr('إغلاق')}
        </button>
      </div>
    </form>
  );
}
