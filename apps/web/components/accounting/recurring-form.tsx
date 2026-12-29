'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { tr, nameOf } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import type { Account } from '../../lib/types';
import { AccountOptions, grid, useLoad } from '../purchases/common';
import { latin } from '../sales/common';
import {
  CUSTOMERS,
  ITEMS,
  useSearchList,
  type Customer,
  type Item,
  type TaxCode,
  type Warehouse,
} from '../sales/data';
import { Alert, Field, Loading, SelectField } from '../ui';

export type Kind = 'journal' | 'expense' | 'sales_invoice';

export const API: Record<Kind, string> = {
  journal: '/v1/recurring/journal-entries',
  expense: '/v1/recurring/expenses',
  sales_invoice: '/v1/recurring/sales-invoices',
};

export const FREQUENCY = {
  weekly: 'أسبوعيًا',
  monthly: 'شهريًا',
  quarterly: 'كل ثلاثة أشهر',
  yearly: 'سنويًا',
} as const;

export interface Saved {
  name: string;
  frequency: keyof typeof FREQUENCY;
  startDate: string;
  endDate: string | null;
  payload: Record<string, unknown>;
}

type Row = Record<string, unknown>;
type Payload = Record<string, unknown>;
interface Named {
  id: string;
  nameAr: string;
  nameEn?: string;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
/** Only what was filled in is sent. */
const clean = <T extends Row>(row: T): Row =>
  Object.fromEntries(Object.entries(row).filter(([, v]) => v !== '' && v !== undefined));

interface EditorProps {
  value: Payload;
  onChange: (next: Payload) => void;
}

/** The lines of a list inside the payload, with a way to add and remove them. */
function useRows(value: Payload, onChange: (next: Payload) => void, blank: Row, start: number) {
  const rows = (value.lines as Row[] | undefined) ?? Array<Row>(start).fill(blank);
  return {
    rows,
    set: (i: number, patch: Row) =>
      onChange({ ...value, lines: rows.map((r, n) => (n === i ? { ...r, ...patch } : r)) }),
    add: () => onChange({ ...value, lines: [...rows, blank] }),
    remove: (i: number) => onChange({ ...value, lines: rows.filter((_, n) => n !== i) }),
  };
}

function RowButtons({ onAdd }: { onAdd: () => void }) {
  return (
    <button type="button" className="t-btn t-btn-ghost" onClick={onAdd}>
      {tr('إضافة سطر')}
    </button>
  );
}

function Branch({ value, onChange, branches }: EditorProps & { branches: Named[] }) {
  return (
    <SelectField
      label={tr('الفرع')}
      value={text(value.branchId)}
      onChange={(e) => onChange({ ...value, branchId: e.target.value })}
    >
      <option value="">{tr('اختر الفرع')}</option>
      {branches.map((b) => (
        <option key={b.id} value={b.id}>
          {nameOf(b)}
        </option>
      ))}
    </SelectField>
  );
}

function Memo({ value, onChange }: EditorProps) {
  return (
    <Field
      label={tr('البيان')}
      value={text(value.memo)}
      maxLength={500}
      onChange={(e) => onChange({ ...value, memo: e.target.value })}
    />
  );
}

function JournalEditor({ value, onChange }: EditorProps) {
  const load = useLoad(async () => {
    const [accounts, options] = await Promise.all([
      api<Account[]>('/v1/accounting/accounts'),
      api<{ branches: Named[] }>(`${API.journal}/options`),
    ]);
    return {
      accounts: accounts.filter((a) => a.isPostable && a.isActive && !a.controlKind),
      branches: options.branches,
    };
  });
  const lines = useRows(value, onChange, { accountId: '' }, 2);
  if (!load.data) return load.error ? <Alert tone="bad" title={load.error} /> : <Loading />;
  const { accounts, branches } = load.data;
  return (
    <>
      <div style={grid}>
        <Branch value={value} onChange={onChange} branches={branches} />
        <Memo value={value} onChange={onChange} />
      </div>
      {lines.rows.map((l, i) => (
        <div key={i} style={grid}>
          <SelectField
            label={tr('الحساب، السطر {n}', { n: i + 1 })}
            value={text(l.accountId)}
            onChange={(e) => lines.set(i, { accountId: e.target.value })}
          >
            <AccountOptions accounts={accounts} />
          </SelectField>
          <Field
            label={tr('مدين')}
            inputMode="decimal"
            value={text(l.debit)}
            onChange={(e) => lines.set(i, { debit: latin(e.target.value), credit: '' })}
          />
          <Field
            label={tr('دائن')}
            inputMode="decimal"
            value={text(l.credit)}
            onChange={(e) => lines.set(i, { credit: latin(e.target.value), debit: '' })}
          />
          <button type="button" className="t-btn t-btn-ghost" onClick={() => lines.remove(i)}>
            {tr('حذف السطر')}
          </button>
        </div>
      ))}
      <RowButtons onAdd={lines.add} />
    </>
  );
}

function ExpenseEditor({ value, onChange }: EditorProps) {
  const load = useLoad(() =>
    api<{ accounts: Account[]; taxCodes: Named[]; branches: Named[] }>(
      '/v1/accounting/expense-vouchers/options',
    ),
  );
  if (!load.data) return load.error ? <Alert tone="bad" title={load.error} /> : <Loading />;
  const { accounts, taxCodes, branches } = load.data;
  const set = (patch: Payload) => onChange({ ...value, ...patch });
  return (
    <div style={grid}>
      <Branch value={value} onChange={onChange} branches={branches} />
      <Field
        label={tr('المستفيد')}
        value={text(value.payee)}
        onChange={(e) => set({ payee: e.target.value })}
      />
      <SelectField
        label={tr('حساب المصروف')}
        value={text(value.expenseAccountId)}
        onChange={(e) => set({ expenseAccountId: e.target.value })}
      >
        <AccountOptions accounts={accounts} types={['expense']} />
      </SelectField>
      <SelectField
        label={tr('دُفع من')}
        value={text(value.cashAccountId)}
        onChange={(e) => set({ cashAccountId: e.target.value })}
      >
        <AccountOptions accounts={accounts} types={['asset']} moneyFirst />
      </SelectField>
      <Field
        label={tr('المبلغ المدفوع (شامل الضريبة)')}
        inputMode="decimal"
        value={text(value.total)}
        onChange={(e) => set({ total: latin(e.target.value) })}
      />
      <SelectField
        label={tr('الضريبة')}
        value={text(value.taxCodeId)}
        onChange={(e) => set({ taxCodeId: e.target.value })}
      >
        <option value="">{tr('بدون ضريبة')}</option>
        {taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {nameOf(t)}
          </option>
        ))}
      </SelectField>
      <Memo value={value} onChange={onChange} />
    </div>
  );
}

function SalesEditor({ value, onChange }: EditorProps) {
  const customers = useSearchList<Customer>(CUSTOMERS);
  const items = useSearchList<Item>(ITEMS);
  const load = useLoad(() =>
    Promise.all([
      api<Warehouse[]>('/v1/inventory/warehouses'),
      api<TaxCode[]>('/v1/sales/tax-codes'),
    ]),
  );
  const lines = useRows(value, onChange, { itemId: '' }, 1);
  if (!load.data) return load.error ? <Alert tone="bad" title={load.error} /> : <Loading />;
  const [warehouses, taxes] = load.data;
  const set = (patch: Payload) => onChange({ ...value, ...patch });
  return (
    <>
      <div style={grid}>
        <Field label={tr('بحث عن عميل')} onChange={(e) => void customers.search(e.target.value)} />
        <SelectField
          label={tr('العميل')}
          value={text(value.customerId)}
          onChange={(e) => set({ customerId: e.target.value })}
        >
          <option value="">{tr('اختر العميل')}</option>
          {customers.rows
            .filter((c) => c.isActive || c.id === value.customerId)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} {nameOf(c)}
              </option>
            ))}
        </SelectField>
        <SelectField
          label={tr('المستودع')}
          value={text(value.warehouseId)}
          onChange={(e) => set({ warehouseId: e.target.value })}
        >
          <option value="">{tr('اختر المستودع')}</option>
          {warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.nameAr}
            </option>
          ))}
        </SelectField>
        <Memo value={value} onChange={onChange} />
        <Field label={tr('بحث عن صنف')} onChange={(e) => void items.search(e.target.value)} />
      </div>
      {lines.rows.map((l, i) => {
        // A line copied in another unit keeps it; its quantity and price are in that unit.
        const pack = l.pack as Row | undefined;
        const typed = pack ?? l;
        const setTyped = (patch: Row) =>
          lines.set(i, pack ? { pack: { ...pack, ...patch } } : patch);
        return (
          <div key={i} style={grid}>
            <SelectField
              label={tr('الصنف، السطر {n}', { n: i + 1 })}
              value={text(l.itemId)}
              onChange={(e) => {
                const item = items.byId.get(e.target.value);
                lines.set(i, {
                  itemId: e.target.value,
                  pack: undefined,
                  // These belonged to the item before.
                  discount: undefined,
                  description: undefined,
                  lotCode: undefined,
                  qty: text(l.qty) || '1',
                  unitPrice:
                    item?.salePriceGross ?? (item?.salePrice == null ? '' : String(item.salePrice)),
                  priceIncludesTax: item?.salePriceGross ? true : undefined,
                  taxCodeId: item?.saleTaxCodeId ?? text(l.taxCodeId),
                });
              }}
            >
              <option value="">{tr('اختر الصنف')}</option>
              {items.rows.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.sku} {x.nameAr}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('الكمية')}
              hint={pack ? text(pack.unit) : undefined}
              inputMode="decimal"
              value={text(typed.qty)}
              onChange={(e) => setTyped({ qty: latin(e.target.value) })}
            />
            <Field
              label={tr('السعر')}
              hint={l.priceIncludesTax ? tr('شامل الضريبة') : undefined}
              inputMode="decimal"
              value={text(typed.unitPrice)}
              onChange={(e) => setTyped({ unitPrice: latin(e.target.value) })}
            />
            <Field
              label={tr('خصم السطر')}
              inputMode="decimal"
              value={text(l.discount)}
              onChange={(e) => lines.set(i, { discount: latin(e.target.value) })}
            />
            <SelectField
              label={tr('الضريبة')}
              value={text(l.taxCodeId)}
              onChange={(e) => lines.set(i, { taxCodeId: e.target.value })}
            >
              <option value="">{tr('اختر الضريبة')}</option>
              {taxes.map((t) => (
                <option key={t.id} value={t.id}>
                  {nameOf(t)}
                </option>
              ))}
            </SelectField>
            <button type="button" className="t-btn t-btn-ghost" onClick={() => lines.remove(i)}>
              {tr('حذف السطر')}
            </button>
          </div>
        );
      })}
      <RowButtons onAdd={lines.add} />
    </>
  );
}

const EDITORS = { journal: JournalEditor, expense: ExpenseEditor, sales_invoice: SalesEditor };

/** A new template, one being edited (`id`), or one started from a document (`from`). */
export function RecurringForm({
  kind,
  id,
  from,
  onDone,
}: {
  kind: Kind;
  id?: string | null;
  from?: string | null;
  onDone: (saved: boolean) => void;
}) {
  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<keyof typeof FREQUENCY>('monthly');
  const [startDate, setStart] = useState(today());
  const [endDate, setEnd] = useState('');
  const [payload, setPayload] = useState<Payload>({});
  const [ready, setReady] = useState(!id && !from);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id && !from) return;
    let stop = false;
    api<Saved>(id ? `${API[kind]}/${id}` : `${API[kind]}/source/${from}`).then(
      (r) => {
        if (stop) return;
        if (id) {
          setName(r.name);
          setFrequency(r.frequency);
          setStart(r.startDate);
          setEnd(r.endDate ?? '');
        }
        setPayload(r.payload);
        setReady(true);
      },
      (err) => {
        if (!stop) setError(messageFor(err));
      },
    );
    return () => {
      stop = true;
    };
  }, [kind, id, from]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const lines = payload.lines as Row[] | undefined;
    try {
      await api(id ? `${API[kind]}/${id}` : API[kind], {
        method: id ? 'PUT' : 'POST',
        body: {
          name: name.trim(),
          frequency,
          startDate,
          endDate: endDate || null,
          payload: clean({ ...payload, ...(lines ? { lines: lines.map(clean) } : {}) }),
        },
      });
      onDone(true);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  const Editor = EDITORS[kind];
  return (
    <form className="t-panel" onSubmit={save}>
      <div className="t-panel-h">{id ? tr('تعديل القالب') : tr('قالب جديد')}</div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        <div style={grid}>
          <Field label={tr('اسم القالب')} value={name} onChange={(e) => setName(e.target.value)} />
          <SelectField
            label={tr('التكرار')}
            value={frequency}
            onChange={(e) => setFrequency(e.target.value as keyof typeof FREQUENCY)}
          >
            {Object.entries(FREQUENCY).map(([k, label]) => (
              <option key={k} value={k}>
                {tr(label)}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('أول موعد')}
            type="date"
            value={startDate}
            onChange={(e) => setStart(e.target.value)}
          />
          <Field
            label={tr('آخر موعد (اختياري)')}
            type="date"
            value={endDate}
            onChange={(e) => setEnd(e.target.value)}
          />
        </div>
        {ready ? <Editor value={payload} onChange={setPayload} /> : <Loading />}
      </div>
      <div className="t-panel-f t-row">
        <button
          type="submit"
          className="t-btn t-btn-primary"
          disabled={busy || !ready || !name.trim() || !startDate}
        >
          {tr('حفظ')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" onClick={() => onDone(false)}>
          {tr('إلغاء')}
        </button>
      </div>
    </form>
  );
}
