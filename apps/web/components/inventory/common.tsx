'use client';

import { compare } from '@trova/money';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { INVENTORY_ERRORS } from '../../lib/messages/inventory';
import { formatAmount } from '../../lib/format';
import { useSession } from '../../lib/session';
import { Dialog } from '../ui';
import { tr } from '../../lib/i18n';

/** Module wording first: the shared map lets another module's text win for the same code. */
export function inventoryMessage(err: unknown): string {
  const own = err instanceof ApiError ? INVENTORY_ERRORS[err.code] : undefined;
  return own ? tr(own) : messageFor(err);
}

export interface Item {
  id: string;
  sku: string;
  barcode: string | null;
  /** Further barcodes, when the item has any. */
  barcodes?: string[];
  nameAr: string;
  nameEn: string;
  baseUnit: string;
  isStocked: boolean;
  tracking: 'none' | 'batch' | 'serial';
  reorderLevel: string | null;
  salePrice: string | null;
  /** What the customer pays, on an item priced with the tax inside; `salePrice` follows from it. */
  salePriceGross?: string | null;
  saleTaxCodeId: string | null;
  categoryId?: string | null;
  /** Set on one size and colour of a model. */
  styleId?: string | null;
  size?: string | null;
  color?: string | null;
  isActive: boolean;
}

export interface Warehouse {
  id: string;
  branchId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
}

export const TRACKING: Record<Item['tracking'], string> = {
  none: 'بدون تتبع',
  batch: 'تشغيلات',
  serial: 'أرقام تسلسلية',
};

export const QTY_RE = /^\d{1,16}(\.\d{1,4})?$/;
export const SIGNED_QTY_RE = /^-?\d{1,16}(\.\d{1,4})?$/;
export const PRICE_RE = /^\d{1,14}(\.\d{1,6})?$/;
export const COUNT_QTY_RE = /^\d{1,12}(\.\d{1,4})?$/;
export const COUNT_COST_RE = /^\d{1,12}(\.\d{1,6})?$/;

/** Arabic-Indic digits and separators typed on a phone become the Latin form the API reads. */
export function latin(value: string): string {
  return value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, '.')
    .trim();
}

export const isQty = (v: string) => QTY_RE.test(v) && compare(v, '0') > 0;

/** Quantity with thousands separators and no trailing zeros. */
export function formatQty(value: string): string {
  return formatAmount(value, 4).replace(/\.?0+$/, '');
}

export const itemLabel = (i: Item) => `${i.sku} ${i.nameAr}`;

export interface Account {
  id: string;
  code: string;
  nameAr: string;
  type: string;
  isPostable: boolean;
  isActive: boolean;
  controlKind: string | null;
}

/** Accounts that may stand on the other side of a stock entry. */
export const offsetChoices = (accounts: Account[] | null) =>
  (accounts ?? []).filter((a) => a.isActive && a.isPostable && !a.controlKind);

/** The accounts a stock document picks from, for users without the chart of accounts too. */
export async function offsetAccountOptions(): Promise<Account[]> {
  try {
    const found = await api<{ accounts: Account[] }>('/v1/inventory/adjustments/options');
    if (Array.isArray(found.accounts)) return found.accounts;
  } catch {
    // A server that has not been redeployed yet: the chart it came from.
  }
  return api<Account[]>('/v1/accounting/accounts');
}

export function ItemSelect({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: string;
  items: Item[];
  onChange: (id: string) => void;
}) {
  const choices = items.filter((i) => (i.isActive && i.isStocked) || i.id === value);
  return (
    <select
      className="t-select"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{tr('اختر صنفًا')}</option>
      {value && !choices.some((i) => i.id === value) ? (
        <option value={value}>{value.slice(0, 8)}</option>
      ) : null}
      {choices.map((i) => (
        <option key={i.id} value={i.id}>
          {itemLabel(i)}
        </option>
      ))}
    </select>
  );
}

/** Loads one GET endpoint; reloads when the company changes. */
export function useLoad<T>(path: string | null) {
  const { access } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    // A slower, older answer must not replace a newer one.
    const mine = ++latest.current;
    try {
      const res = await api<T>(path);
      if (mine !== latest.current) return;
      setData(res);
      setError(null);
    } catch (err) {
      if (mine === latest.current) setError(inventoryMessage(err));
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load, access.companyId]);
  return { data, error, reload: load };
}

export function useOffsetAccounts() {
  const { access } = useSession();
  const [data, setData] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    offsetAccountOptions()
      .then((found) => !stop && setData(found))
      .catch((err: unknown) => !stop && setError(inventoryMessage(err)));
    return () => {
      stop = true;
    };
  }, [access.companyId]);
  return { data, error };
}

/**
 * The item list for pickers. The API returns at most 200 rows, so `search` asks the server
 * by name, SKU or barcode and keeps what it finds.
 */
export function useItems() {
  const { data, error } = useLoad<Item[]>('/v1/inventory/items?limit=200');
  const [found, setFound] = useState<Item[]>([]);
  const items = new Map<string, Item>();
  for (const i of [...(data ?? []), ...found]) items.set(i.id, i);
  const search = useCallback(async (q: string) => {
    const rows = await api<Item[]>(
      `/v1/inventory/items?${new URLSearchParams({ q, limit: '50' })}`,
    );
    setFound((f) => [...f, ...rows]);
    return rows;
  }, []);
  return { items: [...items.values()], byId: items, loaded: data !== null, error, search };
}

/** Search box for long catalogues; a barcode scanner types the code and presses Enter. */
export function ItemFinder({
  search,
  onPick,
}: {
  search: (q: string) => Promise<Item[]>;
  onPick: (item: Item) => void;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  function pick(i: Item) {
    onPick(i);
    setQ('');
    setHits(null);
  }

  async function run() {
    const text = q.trim();
    if (!text) return;
    try {
      const rows = (await search(text)).filter((i) => i.isActive && i.isStocked);
      setError(null);
      const exact = rows.find((i) => i.barcode === text || i.sku === text);
      if (exact) pick(exact);
      else if (rows.length === 1) pick(rows[0]!);
      else setHits(rows);
    } catch (err) {
      setError(inventoryMessage(err));
    }
  }

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div className="t-row" style={{ flexWrap: 'wrap' }}>
        <input
          className="t-input"
          style={{ flex: 1, minWidth: 200 }}
          aria-label={tr('بحث بالاسم أو الرمز أو الباركود')}
          placeholder={tr('امسح الباركود أو اكتب اسم الصنف ثم Enter')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void run();
            }
          }}
        />
        <button type="button" className="t-btn t-btn-secondary" onClick={() => void run()}>
          {tr('إضافة')}
        </button>
      </div>
      {error ? <span className="t-error">{error}</span> : null}
      {hits ? (
        hits.length === 0 ? (
          <span className="t-muted">{tr('لا يوجد صنف مطابق')}</span>
        ) : (
          <div className="t-row" style={{ flexWrap: 'wrap' }}>
            {hits.map((i) => (
              <button
                key={i.id}
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                onClick={() => pick(i)}
              >
                {itemLabel(i)}
              </button>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}

export function Confirm({
  title,
  children,
  action,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  action: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('تراجع')}
          </button>
          <button
            type="button"
            className={`t-btn ${danger ? 't-btn-danger' : 't-btn-primary'}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {action}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>{children}</p>
    </Dialog>
  );
}

export const ADJ_STATUS = {
  draft: { text: 'مسودة', tone: '' },
  pending_approval: { text: 'بانتظار الموافقة', tone: 'is-warn' },
  posted: { text: 'مرحّلة', tone: 'is-ok' },
  rejected: { text: 'مرفوضة', tone: 'is-bad' },
} as const;
export const ADJ_KIND = { opening: 'رصيد افتتاحي', adjustment: 'تسوية' } as const;
export const COUNT_STATUS = {
  open: { text: 'مفتوح', tone: 'is-info' },
  completed: { text: 'منتهٍ', tone: 'is-ok' },
  cancelled: { text: 'ملغى', tone: 'is-bad' },
} as const;
