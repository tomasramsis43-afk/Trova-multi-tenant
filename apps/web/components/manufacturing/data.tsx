'use client';

import { add } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError } from '../../lib/api';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { formatQty } from '../inventory/common';
import { errorText } from '../purchases/common';
import { Alert } from '../ui';
import { tr } from '../../lib/i18n';

export const MFG = '/v1/manufacturing';

export type OrderStatus = 'planned' | 'in_progress' | 'done' | 'cancelled' | 'reversed';
export type Tracking = 'none' | 'batch' | 'serial';
export type RecipeKind = 'produce' | 'on_sale';

export const ORDER_STATUS: Record<OrderStatus, { text: string; tone: string }> = {
  planned: { text: 'مخطط', tone: '' },
  in_progress: { text: 'قيد التنفيذ', tone: 'is-info' },
  done: { text: 'منتهٍ', tone: 'is-ok' },
  cancelled: { text: 'ملغى', tone: 'is-bad' },
  reversed: { text: 'معكوس', tone: 'is-warn' },
};

export const KIND: Record<RecipeKind, { text: string; tone: string }> = {
  produce: { text: 'تُصنع بأمر إنتاج', tone: 'is-info' },
  on_sale: { text: 'تُخصم مكوناتها عند البيع', tone: 'is-ok' },
};

export interface ItemRef {
  id: string;
  sku: string;
  nameAr: string;
  baseUnit: string;
}
export interface Material extends ItemRef {
  tracking: Tracking;
  units: { unit: string; factor: string }[];
}
export interface Product extends ItemRef {
  isStocked: boolean;
}
export interface Candidates {
  products: Product[];
  materials: Material[];
}
export interface WarehouseRef {
  id: string;
  name: string;
  branchId: string;
}
export interface Options {
  warehouses: WarehouseRef[];
  products: (ItemRef & { outputQty: string })[];
  materials: Material[];
  /** Missing on an older server. */
  suppliers?: { id: string; name: string }[];
}
export interface RecipeRow {
  id: string;
  kind: RecipeKind;
  isActive: boolean;
  outputQty: string;
  lineCount: number;
  item: ItemRef & { salePrice: string | null };
  cost: string | null;
  unitCost: string | null;
  margin: string | null;
  missingCost?: boolean;
}
export interface RecipeLine {
  itemId: string;
  sku: string;
  nameAr: string;
  baseUnit: string;
  unit: string | null;
  factor: string;
  qty: string;
  wastePct: string;
  baseQty: string;
  unitCost: string | null;
  cost: string | null;
  tracking: Tracking;
}
export interface Recipe extends Omit<RecipeRow, 'lineCount'> {
  notes: string | null;
  labourCost: string | null;
  overheadCost: string | null;
  lines: RecipeLine[];
  steps: RecipeStep[];
  byProducts: RecipeByProduct[];
}
export interface RecipeStep {
  name: string;
  workCentreId: string;
  minutes: string;
}
export interface RecipeByProduct {
  itemId: string;
  qty: string;
  unitValue: string | null;
}
export interface WorkCentre {
  id: string;
  name: string;
  isActive: boolean;
  hourlyCost: string | null;
  dailyHours: string | null;
  workDays: number[];
  equipmentId: string | null;
  machine: string | null;
}
export interface Schedule {
  dates: string[];
  centres: {
    id: string;
    name: string;
    machine: { id: string; name: string } | null;
    days: {
      date: string;
      working: boolean;
      load: number;
      capacity: number | null;
      stopped: boolean;
      service: string | null;
    }[];
  }[];
  orders: {
    id: string;
    number: string;
    status: OrderStatus;
    product: string;
    plannedDate: string;
    start: string | null;
    finish: string | null;
    late: boolean;
  }[];
}
export interface OrderRow {
  id: string;
  number: string;
  status: OrderStatus;
  item: ItemRef;
  plannedQty: string;
  producedQty: string | null;
  plannedDate: string;
  finishedOn: string | null;
  productCost: string | null;
  short: boolean;
}
export interface OrderMaterial {
  itemId: string;
  sku: string;
  nameAr: string;
  baseUnit: string;
  tracking: Tracking;
  plannedQty: string;
  onHand: string;
  short: string;
  hasRecipe: boolean;
  consumed: { lotCode: string | null; qty: string; cost: string | null }[];
  lots?: { code: string; qty: string; expiryDate: string | null }[];
}
export interface OrderDetail {
  id: string;
  number: string;
  status: OrderStatus;
  item: ItemRef & { tracking: Tracking };
  plannedQty: string;
  producedQty: string | null;
  scrapQty: string;
  plannedDate: string;
  startedOn: string | null;
  finishedOn: string | null;
  reversedOn: string | null;
  closeReason: string | null;
  notes: string | null;
  subcontractor?: { id: string; nameAr: string } | null;
  variances?: Variances | null;
  invoices?: { id: string; number: string | null; status: string }[];
  warehouse: { id: string; name: string };
  outputWarehouse: { id: string; name: string };
  labourCost: string | null;
  overheadCost: string | null;
  materialCost: string | null;
  productCost: string | null;
  unitCost: string | null;
  materials: OrderMaterial[];
  completions: { no: number; date: string; qty: string; cost: string | null }[];
  steps: {
    no: number;
    name: string;
    workCentre: string;
    plannedMinutes: string;
    actualMinutes: string | null;
    spentMinutes?: string;
  }[];
  byProducts: (ItemRef & { plannedQty: string; madeQty: string | null })[];
  outputs: {
    reversed?: boolean;
    qty: string;
    lotCode: string | null;
    expiryDate: string | null;
    cost: string | null;
  }[];
  entries: { id: string; number: string | null; date: string }[];
}
export interface StandardRow {
  itemId: string;
  sku: string;
  nameAr: string;
  baseUnit: string;
  standard: { unitCost: string; setAt: string } | null;
  current: string | null;
}
export interface Variances {
  standardCost: string;
  price: string;
  usage: string;
  labour: string;
  overhead: string;
  total: string;
}
export interface FloorStep {
  no: number;
  name: string;
  workCentreId: string;
  plannedMinutes: string;
  spentMinutes: string;
  runningSince: string | null;
  done: boolean;
}
export interface ShopFloor {
  centres: { id: string; name: string }[];
  orders: {
    id: string;
    number: string;
    product: string;
    unit: string;
    qty: string;
    steps: FloorStep[];
  }[];
}
export interface Requirement {
  itemId: string;
  sku: string;
  nameAr: string;
  baseUnit: string;
  warehouse: { id: string; name: string };
  required: string;
  onHand: string;
  /** Ordered from suppliers and not yet received. Missing on an older server. */
  onOrder?: string;
  short: string;
  orders: number;
}

export const total = (values: string[]) => (values.length ? add(...values) : '0');

export const qty = (v: string) => formatQty(v);

export function useMfgAccess() {
  const { access } = useSession();
  const may = (p: string) => can(access, `manufacturing.${p}`);
  return { access, may };
}

export interface Failure {
  code: string;
  text: string;
}

/** Names the ingredient that ran short, when the server says which one. */
export function failureOf(err: unknown, names?: Map<string, string>): Failure {
  const code = err instanceof ApiError ? err.code : '';
  let text = errorText(err, MANUFACTURING_ERRORS);
  if (err instanceof ApiError && code === 'INSUFFICIENT_STOCK') {
    const name = names?.get(String(err.details.itemId));
    if (name) text += tr(' الصنف: {name}.', { name });
    if (typeof err.details.available === 'string') {
      text += tr(' المتاح: {available}', { available: formatQty(err.details.available) });
    }
  }
  return { code, text };
}

/** One write at a time, keeping the server's code for the hint that goes with it. */
export function useMfgSave(names?: Map<string, string>) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  async function save(fn: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setFailure(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setFailure(failureOf(err, names));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, failure, save };
}

export function FailureAlert({ failure }: { failure: Failure | null }) {
  const { may } = useMfgAccess();
  if (!failure) return null;
  return (
    <Alert tone="bad" title={failure.text}>
      {failure.code === 'MFG_ACCOUNT_MISSING' && may('settings.manage') ? (
        <Link href="/manufacturing/settings">{tr('افتح إعدادات التصنيع')}</Link>
      ) : null}
    </Alert>
  );
}
