'use client';

import Link from 'next/link';
import { useId, useState, type TextareaHTMLAttributes } from 'react';
import { ApiError } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { formatQty } from '../inventory/common';
import { errorText, money, StatusBadge } from '../purchases/common';
import { Alert } from '../ui';
import type { Unit } from './format';
import { tr } from '../../lib/i18n';

export const MNT = '/v1/maintenance';

export type OrderStatus = 'open' | 'in_progress' | 'done' | 'cancelled';

export const ORDER_STATUS: Record<OrderStatus, { text: string; tone: string }> = {
  open: { text: 'مفتوح', tone: '' },
  in_progress: { text: 'قيد التنفيذ', tone: 'is-info' },
  done: { text: 'منتهٍ', tone: 'is-ok' },
  cancelled: { text: 'ملغى', tone: 'is-bad' },
};

export const isOpen = (status: OrderStatus) => status === 'open' || status === 'in_progress';

export type Person = { userId: string; email: string } | null;
export interface EquipmentRef {
  id: string;
  code: string;
  name: string;
}
export type MeterUnit = 'km' | 'hour';
export const METER_UNIT = { km: 'كيلومتر', hour: 'ساعة تشغيل' } as const;
export interface PlannedPart {
  itemId: string;
  qty: string;
  sku: string;
  nameAr: string;
  baseUnit: string;
}

export interface Options {
  equipment: (EquipmentRef & {
    location: string | null;
    branchId: string;
    isDown: boolean;
    /** Absent on a server that has not been redeployed: then every receive is a new device. */
    serialNo?: string | null;
    customerId?: string | null;
    hasOpenOrder?: boolean;
    meterUnit?: MeterUnit | null;
  })[];
  people: { userId: string; email: string }[];
  branches: { id: string; name: string }[];
  warehouses: { id: string; name: string }[];
  canUseParts: boolean;
  categories: string[];
  customers: { id: string; nameAr: string }[];
}
export interface EquipmentRow extends EquipmentRef {
  category: string | null;
  location: string | null;
  branch: { id: string; name: string };
  isActive: boolean;
  isDown: boolean;
  openOrders: number;
  nextDue: string | null;
}
export interface Plan {
  id: string;
  equipment: EquipmentRef;
  title: string;
  instructions: string | null;
  every: number;
  unit: Unit;
  startsOn: string;
  nextDue: string;
  leadDays: number;
  fromCompletion: boolean;
  assignee: Person;
  isActive: boolean;
  lastDoneOn: string | null;
  openOrderId: string | null;
  /** Absent on a server that has not been redeployed. */
  contractId?: string | null;
  meterUnit?: MeterUnit | null;
  meterEvery?: string | null;
  meterNext?: string | null;
  parts?: PlannedPart[];
}
export interface Equipment extends EquipmentRow {
  manufacturer: string | null;
  model: string | null;
  serialNo: string | null;
  purchasedOn: string | null;
  warrantyUntil: string | null;
  asset: EquipmentRef | null;
  responsible: Person;
  notes: string | null;
  customer: CustomerRef;
  /** Absent on a server that has not been redeployed. */
  meter?: { unit: MeterUnit; value: string | null; on: string | null } | null;
  plans: Plan[];
  totals: {
    orders: number;
    breakdowns: number;
    downtimeHours: string;
    partsCost: string | null;
    labourCost: string | null;
    externalCost: string | null;
    totalCost: string | null;
  };
}
export interface OrderRow {
  id: string;
  number: string;
  kind: 'corrective' | 'preventive';
  status: OrderStatus;
  title: string;
  urgent: boolean;
  equipment: EquipmentRef;
  assignee: Person;
  dueDate: string | null;
  overdue: boolean;
  isDown: boolean;
  createdAt: string;
  finishedOn: string | null;
  totalCost: string | null;
}
export type CustomerRef = { id: string; nameAr: string } | null;

export interface PartIssue {
  id: string;
  date: string;
  warehouse: { id: string; name: string };
  cost: string | null;
  returnedOn: string | null;
  returnReason: string | null;
  lines: {
    lineNo: number;
    returnedQty: string;
    salePrice: string | null;
    /** Set when the item is priced with the tax inside. Missing on an older server. */
    salePriceGross?: string | null;
    itemId: string;
    sku: string;
    nameAr: string;
    baseUnit: string;
    qty: string;
    lotCode: string | null;
    cost: string | null;
  }[];
  entries: { id: string; number: string | null }[];
}
export interface Order extends OrderRow {
  description: string | null;
  branch: { id: string; name: string };
  plan: { id: string; title: string } | null;
  contract?: { id: string; number: string; includesParts: boolean } | null;
  /** Absent on a server that has not been redeployed. */
  planParts?: PlannedPart[];
  visitAt?: string | null;
  visitMinutes?: number | null;
  /** Only the state for whoever may not see prices. */
  quote?: Quote | Pick<Quote, 'status'> | null;
  signature?: { signerName: string; signedAt: string; image: string } | null;
  planDue: string | null;
  reportedBy: Person;
  customer: CustomerRef;
  invoice: { id: string; number: string | null; status: string } | null;
  downFrom: string | null;
  downTo: string | null;
  downtimeHours: string | null;
  startedOn: string | null;
  workDone: string | null;
  vendor: string | null;
  labourCost: string | null;
  externalCost: string | null;
  partsCost: string | null;
  closeReason: string | null;
  can: { work: boolean; manage: boolean; parts: boolean };
  parts: PartIssue[];
}
export interface PartsItem {
  itemId: string;
  sku: string;
  nameAr: string;
  baseUnit: string;
  tracking: 'none' | 'batch' | 'serial';
  onHand: string;
  lots: { code: string; qty: string; expiryDate: string | null }[];
}

export interface Quote {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  lines: { description: string; qty: string; unitPrice: string }[];
  taxCodeId: string;
  pricesIncludeTax: boolean;
  net: string;
  tax: string;
  total: string;
  validUntil: string;
  notes: string | null;
  approverName: string | null;
  method: 'in_person' | 'phone' | 'message' | null;
  reason: string | null;
}

export interface VisitCard {
  id: string;
  number: string;
  title: string;
  status: OrderStatus;
  urgent: boolean;
  visitAt: string | null;
  visitMinutes: number | null;
  dueDate: string | null;
  assigneeId: string | null;
  equipment: string;
  location: string | null;
  customer: { name: string; phone: string | null; address: string | null } | null;
  signed: boolean;
  quotePending?: boolean;
}
export interface Calendar {
  date: string;
  visits: VisitCard[];
  unscheduled: VisitCard[];
  technicians: { userId: string; email: string }[];
}

export type ContractState = 'active' | 'expired' | 'ended';
export const CONTRACT_STATE: Record<ContractState, { text: string; tone: string }> = {
  active: { text: 'ساري', tone: 'is-ok' },
  expired: { text: 'انتهت مدته', tone: 'is-warn' },
  ended: { text: 'أُنهي', tone: '' },
};
export interface ContractRow {
  id: string;
  number: string;
  title: string;
  customer: string;
  startDate: string;
  endDate: string;
  amount: string;
  billingMonths: number;
  state: ContractState;
  overdue: number;
}
export interface Contract extends Omit<ContractRow, 'customer' | 'overdue'> {
  customer: { id: string; nameAr: string; phone: string | null };
  branch: { id: string; name: string };
  taxCode: { id: string; nameAr: string };
  endedOn: string | null;
  visitMonths: number;
  includesParts: boolean;
  notes: string | null;
  equipment: EquipmentRef[];
  technicians: string[];
  installments: {
    id: string;
    seq: number;
    dueDate: string;
    periodFrom: string | null;
    periodTo: string | null;
    amount: string;
    paid: string;
    credited: string;
    open: string;
    invoiceId: string | null;
    cancelled: boolean;
    overdue: boolean;
  }[];
  visits: {
    id: string;
    number: string;
    status: OrderStatus;
    dueDate: string | null;
    finishedOn: string | null;
    equipment: EquipmentRef;
  }[];
  planned: { date: string; equipment: EquipmentRef }[];
}
export interface ContractOptions {
  currency: string;
  customers: { id: string; nameAr: string }[];
  equipment: (EquipmentRef & { customerId: string })[];
  branches: { id: string; name: string }[];
  taxCodes: { id: string; nameAr: string; rate: string }[];
  people: { userId: string; email: string }[];
}

export function useMntAccess() {
  const { access } = useSession();
  const may = (p: string) => can(access, `maintenance.${p}`);
  const partsOn = access.modules.includes('inventory') && access.modules.includes('accounting');
  return { access, may, partsOn, mayReport: may('orders.report') || may('orders.manage') };
}

export interface Failure {
  code: string;
  text: string;
}

/** Names the part that ran short, when the server says which one. */
export function failureOf(err: unknown, names?: Map<string, string>): Failure {
  const code = err instanceof ApiError ? err.code : '';
  let text = errorText(err, MAINTENANCE_ERRORS);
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
export function useMntSave(names?: Map<string, string>) {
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
  const { may } = useMntAccess();
  if (!failure) return null;
  return (
    <Alert tone="bad" title={failure.text}>
      {failure.code === 'MAINT_ACCOUNT_MISSING' && may('settings.manage') ? (
        <Link href="/maintenance/settings">{tr('افتح حساب الصيانة')}</Link>
      ) : null}
    </Alert>
  );
}

export function TextArea({
  label,
  ...area
}: { label: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <div className="t-field" style={{ gridColumn: '1 / -1' }}>
      <label className="t-label" htmlFor={id}>
        {label}
      </label>
      <textarea id={id} className="t-textarea" maxLength={2000} {...area} />
    </div>
  );
}

/** Members to assign; the one already chosen stays listed even if they have left. */
export function PeopleOptions({
  people,
  current,
}: {
  people: Options['people'];
  current?: Person;
}) {
  const all =
    current && !people.some((p) => p.userId === current.userId) ? [current, ...people] : people;
  return (
    <>
      <option value="">{tr('بدون تحديد')}</option>
      {all.map((p) => (
        <option key={p.userId} value={p.userId}>
          {p.email}
        </option>
      ))}
    </>
  );
}

export function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function OrderBadges({ order }: { order: OrderRow }) {
  return (
    <>
      {order.urgent && isOpen(order.status) ? (
        <span className="t-badge is-bad">{tr('عاجل')}</span>
      ) : null}
      {order.overdue ? <span className="t-badge is-warn">{tr('متأخر')}</span> : null}
      {order.isDown ? <span className="t-badge is-bad">{tr('المعدة متوقفة')}</span> : null}
      {order.kind === 'preventive' ? <span className="t-badge">{tr('دورية')}</span> : null}
      <StatusBadge status={order.status} of={ORDER_STATUS} />
    </>
  );
}

/** Orders as links; `withEquipment` is off on the page of one equipment. */
export function OrderList({
  rows,
  withEquipment = true,
}: {
  rows: OrderRow[];
  withEquipment?: boolean;
}) {
  const { access } = useMntAccess();
  return (
    <ul className="t-list">
      {rows.map((r) => (
        <li key={r.id}>
          <Link href={`/maintenance/orders/${r.id}`} className="t-list-row mnt-row">
            <span className="mnt-main">
              <b>{r.title}</b>
              <span className="t-muted" style={{ display: 'block' }}>
                {withEquipment ? `${r.equipment.name} · ` : ''}
                <span className="t-num">{r.number}</span>
                {r.dueDate ? (
                  <>
                    {' '}
                    {tr('· الاستحقاق')} <span className="t-num">{formatDate(r.dueDate)}</span>
                  </>
                ) : null}
              </span>
            </span>
            <span className="t-row mnt-side">
              {r.totalCost !== null && !isOpen(r.status) ? (
                <span className="t-num">{money(r.totalCost, access.company.baseCurrency)}</span>
              ) : null}
              <OrderBadges order={r} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
