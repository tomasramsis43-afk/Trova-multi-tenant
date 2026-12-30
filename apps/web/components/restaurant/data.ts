'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { RESTAURANT_ERRORS } from '../../lib/messages/restaurant';
import type { TillOrder } from '../../lib/pos/orders';
import { tr } from '../../lib/i18n';

export const R = '/v1/restaurant';

export type OrderKind = TillOrder['kind'];
export type OrderStatus = 'open' | 'paid' | 'cancelled';
export type LineStatus = 'new' | 'sent' | 'preparing' | 'ready' | 'served' | 'cancelled';

export interface Branch {
  id: string;
  name: string;
}
export interface Named {
  id: string;
  name: string;
}

export interface FloorTable {
  id: string;
  name: string;
  seats: number;
  isActive: boolean;
  order: null | {
    id: string;
    number: number;
    openedAt: string;
    guests: number | null;
    total: string | null;
    unsent: number;
    ready: number;
  };
}
export interface Area {
  id: string;
  name: string;
  tables: FloorTable[];
}

export interface OrderRow {
  id: string;
  number: number;
  day: string;
  kind: OrderKind;
  tableName: string | null;
  customerName: string | null;
  phone: string | null;
  status: OrderStatus;
  openedAt: string;
  closedAt: string | null;
  total: string | null;
  unpaid: string | null;
  unsent: number;
  ready: number;
}

export interface LineOption {
  optionId: string;
  name: string;
  itemId: string | null;
  unitPrice?: string | null;
  /** Set when the price was typed with the tax inside; `unitPrice` stays before tax. */
  priceWithTax?: string | null;
  taxRate?: string | null;
}
export interface OrderLine {
  id: string;
  itemId: string;
  name: string;
  options: LineOption[];
  qty: number;
  paidQty: number;
  note: string | null;
  status: LineStatus;
  course: number | null;
  /** Sent to the kitchen, waiting to be called for. */
  held: boolean;
  round: number | null;
  stationId: string | null;
  /** Null when the item can no longer be sold. */
  unitPrice: string | null;
  /** Set when the price was typed with the tax inside; `unitPrice` stays before tax. */
  priceWithTax?: string | null;
  taxRate: string | null;
  cancelReason: string | null;
}
export interface Order {
  id: string;
  branchId: string;
  number: number;
  day: string;
  kind: OrderKind;
  status: OrderStatus;
  tableId: string | null;
  tableName: string | null;
  guests: number | null;
  customerName: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  zoneId: string | null;
  driverId: string | null;
  delivery: DeliveryState | null;
  cancelReason: string | null;
  openedAt: string;
  lines: OrderLine[];
}

export type DeliveryState = 'waiting' | 'out' | 'delivered' | 'returned';
export const DELIVERY_STATE: Record<DeliveryState, { text: string; tone: string }> = {
  waiting: { text: 'بانتظار الخروج', tone: 'is-info' },
  out: { text: 'في الطريق', tone: 'is-warn' },
  delivered: { text: 'سُلّم', tone: 'is-ok' },
  returned: { text: 'لم يُسلّم', tone: 'is-bad' },
};

export interface Zone {
  id: string;
  name: string;
  itemId: string | null;
  isActive: boolean;
  fee: string | null;
}
export interface Driver {
  id: string;
  name: string;
  phone: string | null;
  isActive: boolean;
}

export interface Option {
  id: string;
  name: string;
  itemId: string | null;
  itemName: string | null;
  unitPrice: string | null;
  /** Set when the price was typed with the tax inside; `unitPrice` stays before tax. */
  priceWithTax?: string | null;
  soldOut?: boolean;
  taxRate?: string | null;
}
export interface OptionGroup {
  id: string;
  name: string;
  minChoices: number;
  maxChoices: number;
  options: Option[];
}
export interface MenuItem {
  id: string;
  itemId: string;
  sku: string;
  name: string;
  unitPrice: string | null;
  /** Set when the price was typed with the tax inside; `unitPrice` stays before tax. */
  priceWithTax?: string | null;
  taxRate: string | null;
  stationId: string | null;
  soldOut: boolean;
  sellable: boolean;
  groupIds: string[];
}
export interface MenuSection {
  id: string;
  name: string;
  course: number | null;
  items: MenuItem[];
}
export interface Menu {
  sections: MenuSection[];
  groups: OptionGroup[];
}
export interface Candidate {
  id: string;
  sku: string;
  name: string;
  unitPrice: string;
  /** Set when the price was typed with the tax inside; `unitPrice` stays before tax. */
  priceWithTax?: string | null;
}

export interface KitchenLine {
  id: string;
  name: string;
  options: string[];
  qty: number;
  note: string | null;
  status: LineStatus;
  course: number | null;
  held: boolean;
  stationId: string | null;
}
export interface Ticket {
  orderId: string;
  number: number;
  kind: OrderKind;
  tableName: string | null;
  round: number | null;
  sentAt: string;
  notes: string | null;
  lines: KitchenLine[];
}

export const COURSES: [number, string][] = [
  [1, 'المقبلات'],
  [2, 'الأطباق الرئيسية'],
  [3, 'الحلويات'],
];

export const LINE_STATUS: Record<LineStatus, { text: string; tone: string }> = {
  new: { text: 'لم يُرسل', tone: '' },
  sent: { text: 'في المطبخ', tone: 'is-info' },
  preparing: { text: 'قيد التحضير', tone: 'is-warn' },
  ready: { text: 'جاهز', tone: 'is-ok' },
  served: { text: 'قُدّم', tone: '' },
  cancelled: { text: 'ملغي', tone: 'is-bad' },
};

export const ORDER_STATUS: Record<OrderStatus, { text: string; tone: string }> = {
  open: { text: 'مفتوح', tone: 'is-info' },
  paid: { text: 'مدفوع', tone: 'is-ok' },
  cancelled: { text: 'ملغي', tone: 'is-bad' },
};

export const minutesSince = (at: string, now = Date.now()) =>
  Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));

export function restaurantMessage(err: unknown): string {
  const own = err instanceof ApiError ? RESTAURANT_ERRORS[err.code] : undefined;
  return own ? tr(own) : messageFor(err);
}

/** One write at a time, with its error line. */
export function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    // A second tap before the screen redraws must not send the same thing twice.
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError(restaurantMessage(err));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

/**
 * Loads for `key`, then again every `ms` while the page can be seen. One request at a time; data
 * of another key is never shown.
 */
export function useLive<T>(load: () => Promise<T>, key: string | null, ms = 0) {
  const [state, setState] = useState<{ key: string; data: T } | null>(null);
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(null);
  const [tick, setTick] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  /** Callers of `reload` waiting for what it brings. */
  const waiting = useRef<(() => void)[]>([]);

  useEffect(() => {
    if (key === null) return;
    let stop = false;
    let running = false;
    let timer: number | undefined;
    async function go() {
      window.clearTimeout(timer);
      if (stop || running) return;
      running = true;
      try {
        const data = await latest.current();
        if (stop) return;
        setState({ key: key!, data });
        setFailed(null);
      } catch (error) {
        if (!stop) setFailed({ key: key!, error });
      } finally {
        running = false;
        if (!stop) waiting.current.splice(0).forEach((done) => done());
        if (!stop && ms && document.visibilityState !== 'hidden') {
          timer = window.setTimeout(() => void go(), ms);
        }
      }
    }
    const seen = () => {
      if (document.visibilityState === 'hidden') window.clearTimeout(timer);
      else void go();
    };
    void go();
    if (ms) document.addEventListener('visibilitychange', seen);
    return () => {
      stop = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [key, ms, tick]);

  /** Resolves once the new data, or the failure to get it, is in. */
  const reload = useCallback(
    () =>
      new Promise<void>((done) => {
        waiting.current.push(done);
        setTick((t) => t + 1);
      }),
    [],
  );
  const current = failed && failed.key === key ? failed.error : null;
  return {
    data: state && state.key === key ? state.data : null,
    error: current ? restaurantMessage(current) : null,
    reload,
  };
}

const BRANCH_KEY = 'trova-restaurant-branch';

/** The branch this device works in, remembered. */
export function useBranch() {
  const { data, error } = useLive(() => api<Branch[]>(`${R}/branches`), 'branches');
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    try {
      setChosen(localStorage.getItem(BRANCH_KEY));
    } catch {
      /* storage blocked: the first branch is used */
    }
  }, []);
  const branchId = data ? ((data.find((b) => b.id === chosen) ?? data[0])?.id ?? null) : null;
  const choose = useCallback((id: string) => {
    setChosen(id);
    try {
      localStorage.setItem(BRANCH_KEY, id);
    } catch {
      /* lasts for this page only */
    }
  }, []);
  return { branches: data, branchId, choose, error };
}
