'use client';

import { compare, mul } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import {
  ConfirmDialog,
  latin,
  Messages,
  salesMessage,
  useAction,
  useLoad,
  useMoney,
} from '../sales/common';
import { ITEMS, type Item, type TaxCode, type Warehouse } from '../sales/data';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../ui';
import { ClaimOptions } from './claim-options';
import type { Target } from './billing-data';
import { PROJECTS, type ProjectDetail } from './data';

interface Line {
  id: string;
  description: string;
  qty: string;
  unitPrice: string;
  claimedQty: string;
}

interface Claim {
  id: string;
  number: number;
  invoiceId: string;
  invoiceNumber: string | null;
  status: string;
  total: string;
  retention: string;
  advance: string;
  open: string | null;
}

interface Contract {
  id: string;
  number: number;
  title: string;
  date: string;
  status: 'active' | 'closed';
  notes: string | null;
  supplierId: string;
  supplierName: string | null;
  retentionPercent: string | null;
  lines: Line[];
  claims: Claim[];
  nextClaimNumber: number;
  retentionHeld: string;
  advanceAvailable: string;
}

interface Data {
  rows: Contract[];
  vatRegistered: boolean;
  defaults: {
    warehouseId: string | null;
    itemId: string | null;
    taxCodeId: string | null;
    zeroTaxCodeId: string | null;
  };
}

interface Supplier {
  id: string;
  nameAr: string;
  isActive?: boolean;
}

interface Lists {
  warehouses: Warehouse[];
  taxes: TaxCode[];
  services: Item[];
}

const QTY = /^\d{1,12}(\.\d{1,4})?$/;
const PRICE = /^\d{1,14}(\.\d{1,6})?$/;
const trim = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

/** The work a project gives out to subcontractors, their claims and what we hold from them. */
export function ProjectSubcontracts({ project }: { project: ProjectDetail }) {
  const { access } = useSession();
  const { money } = useMoney();
  const base = `${PROJECTS}/${project.id}/subcontracts`;
  const [seed, setSeed] = useState(0);
  const data = useLoad(() => api<Data>(base), `${project.id}|${seed}`);
  const lists = useLoad(async (): Promise<Lists> => {
    const [warehouses, taxes, items] = await Promise.all([
      api<Warehouse[]>('/v1/inventory/warehouses'),
      api<TaxCode[]>('/v1/sales/tax-codes'),
      api<Item[]>(ITEMS),
    ]);
    return { warehouses, taxes, services: items.filter((i) => !i.isStocked && i.isActive) };
  }, `${project.id}|${seed}`);
  const [editing, setEditing] = useState<Contract | 'new' | null>(null);
  const [claiming, setClaiming] = useState<Contract | null>(null);
  const [releasing, setReleasing] = useState<Contract | null>(null);
  const [deleting, setDeleting] = useState<Contract | null>(null);
  const { busy, error, notice, run } = useAction();
  const manage = can(access, 'projects.projects.manage');
  const billing = manage && can(access, 'purchases.invoices.create');

  if (!data.data) return data.error ? <Messages error={data.error} /> : <Loading />;
  const d = data.data;
  const reload = () => {
    setSeed((n) => n + 1);
    data.reload();
  };
  const done = () => {
    setEditing(null);
    setClaiming(null);
    setReleasing(null);
    reload();
  };

  return (
    <>
      <Messages error={error ?? lists.error} notice={notice} />
      {manage ? (
        <div className="t-row">
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setEditing('new')}
          >
            {tr('عقد مقاولة باطن')}
          </button>
        </div>
      ) : null}
      {d.rows.length === 0 ? (
        <Empty title={tr('لا توجد عقود مقاولي باطن')}>
          {tr('سجّل عقد كل مقاول باطن لتتابع مستخلصاته والمحتجز منه وتدخل تكلفتها في المشروع.')}
        </Empty>
      ) : null}
      {d.rows.map((c) => {
        const value = c.lines.reduce((sum, l) => sum + Number(mul(l.qty, l.unitPrice)), 0);
        return (
          <section className="t-panel" key={c.id} aria-labelledby={`sub-${c.id}`}>
            <div className="t-panel-h">
              <h2 id={`sub-${c.id}`}>{c.title}</h2>
              <span className="t-muted">{c.supplierName}</span>
              {c.status === 'closed' ? <span className="t-badge">{tr('مغلق')}</span> : null}
            </div>
            <div className="t-panel-b t-stack">
              <dl className="t-sums">
                <div>
                  <dt>{tr('قيمة العقد')}</dt>
                  <dd className="t-num">{money(value.toFixed(2))}</dd>
                </div>
                <div>
                  <dt>{tr('المحتجز القائم')}</dt>
                  <dd className="t-num">{money(c.retentionHeld)}</dd>
                </div>
              </dl>
              <ul className="t-rows">
                {c.lines.map((l) => (
                  <li key={l.id}>
                    <span className="t-grow">{l.description}</span>
                    <span className="t-num t-muted">
                      {tr('المنجز {done} من {qty}', {
                        done: trim(l.claimedQty),
                        qty: trim(l.qty),
                      })}
                    </span>
                    <span className="t-num">{money(mul(l.qty, l.unitPrice))}</span>
                  </li>
                ))}
              </ul>
              {c.claims.length ? (
                <ul className="t-cards">
                  {c.claims.map((x) => (
                    <li key={x.id}>
                      <Link href={`/purchases/invoices/${x.invoiceId}`}>
                        {tr('مستخلص {n}', { n: x.number })} {x.invoiceNumber ?? tr('مسودة')}
                      </Link>
                      <span>
                        <span className="t-num">{money(x.total)}</span> · {tr('محتجز')}{' '}
                        <span className="t-num">{money(x.retention)}</span>
                        {x.open !== null ? (
                          <>
                            {' · '}
                            {tr('المتبقي')} <span className="t-num">{money(x.open)}</span>
                            {Number(x.open) > 0 && can(access, 'purchases.payments.create') ? (
                              <>
                                {' · '}
                                <Link href={`/purchases/payments?new=1&invoice=${x.invoiceId}`}>
                                  {tr('ادفع')}
                                </Link>
                              </>
                            ) : null}
                          </>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="t-money-actions">
                {billing && c.status === 'active' ? (
                  <button
                    type="button"
                    className="t-btn t-btn-primary"
                    onClick={() => setClaiming(c)}
                  >
                    {tr('مستخلص جديد')}
                  </button>
                ) : null}
                {billing && Number(c.retentionHeld) > 0 ? (
                  <button
                    type="button"
                    className="t-btn t-btn-secondary"
                    onClick={() => setReleasing(c)}
                  >
                    {tr('الإفراج عن المحتجز')}
                  </button>
                ) : null}
                {can(access, 'purchases.payments.create') ? (
                  <Link className="t-btn t-btn-secondary" href="/purchases/payments?new=1">
                    {tr('دفعة للمقاول')}
                  </Link>
                ) : null}
                {manage ? (
                  <>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      onClick={() => setEditing(c)}
                    >
                      {tr('تعديل')}
                    </button>
                    {c.claims.length === 0 ? (
                      <button
                        type="button"
                        className="t-btn t-btn-danger-quiet"
                        onClick={() => setDeleting(c)}
                      >
                        {tr('حذف')}
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
          </section>
        );
      })}

      {editing ? (
        <ContractDialog
          base={base}
          contract={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={done}
        />
      ) : null}
      {claiming || releasing ? (
        <BillDialog
          base={base}
          projectCode={project.code}
          contract={(claiming ?? releasing)!}
          release={Boolean(releasing)}
          data={d}
          lists={lists.data ?? undefined}
          onSetUp={reload}
          onClose={() => {
            setClaiming(null);
            setReleasing(null);
          }}
          onSaved={done}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          title={tr('حذف العقد')}
          confirm={tr('نعم، احذفه')}
          danger
          busy={busy}
          onClose={() => setDeleting(null)}
          onConfirm={() =>
            void run(async () => {
              await api(`${base}/${deleting.id}`, { method: 'DELETE' });
            }).then(() => {
              setDeleting(null);
              reload();
            })
          }
        >
          {tr('يُحذف عقد المقاول من الباطن وبنوده.')}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

interface Row {
  id?: string;
  description: string;
  qty: string;
  unitPrice: string;
}

function ContractDialog({
  base,
  contract,
  onClose,
  onSaved,
}: {
  base: string;
  contract?: Contract;
  onClose: () => void;
  onSaved: () => void;
}) {
  const suppliers = useLoad(() => api<Supplier[]>('/v1/purchases/suppliers'), 'suppliers');
  const [supplierId, setSupplier] = useState(contract?.supplierId ?? '');
  const [title, setTitle] = useState(contract?.title ?? '');
  const [date, setDate] = useState(contract?.date ?? today());
  const [retention, setRetention] = useState(contract?.retentionPercent ?? '');
  const [status, setStatus] = useState(contract?.status ?? 'active');
  const [rows, setRows] = useState<Row[]>(
    contract
      ? contract.lines.map((l) => ({
          id: l.id,
          description: l.description,
          qty: trim(l.qty),
          unitPrice: trim(l.unitPrice),
        }))
      : [{ description: '', qty: '1', unitPrice: '' }],
  );
  const { busy, error, run } = useAction();
  const set = (i: number, patch: Partial<Row>) =>
    setRows(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const retentionOk =
    !retention || (/^\d{1,3}(\.\d{1,2})?$/.test(retention) && Number(retention) <= 100);
  const ok =
    Boolean(supplierId && title.trim()) &&
    retentionOk &&
    rows.every(
      (r) =>
        r.description.trim() && QTY.test(r.qty) && Number(r.qty) > 0 && PRICE.test(r.unitPrice),
    );

  async function save() {
    const terms = {
      title: title.trim(),
      retentionPercent: retention || null,
      lines: rows.map((r) => ({
        ...(r.id ? { id: r.id } : {}),
        description: r.description.trim(),
        qty: r.qty,
        unitPrice: r.unitPrice,
      })),
    };
    const saved = await run(async () => {
      if (contract) {
        await api(`${base}/${contract.id}`, { method: 'PUT', body: { ...terms, status } });
      } else {
        await api(base, { method: 'POST', body: { ...terms, supplierId, date } });
      }
    });
    if (saved) onSaved();
  }

  return (
    <Dialog
      title={contract ? tr('تعديل العقد') : tr('عقد مقاولة باطن')}
      onClose={onClose}
      wide
      footer={
        <button
          type="button"
          className="t-btn t-btn-primary"
          disabled={busy || !ok}
          onClick={() => void save()}
        >
          {tr('حفظ العقد')}
        </button>
      }
    >
      <div className="t-stack">
        <Messages error={error ?? suppliers.error} />
        {contract ? (
          <p className="t-muted">{contract.supplierName}</p>
        ) : (
          <SelectField
            label={tr('المقاول من الباطن (مورد)')}
            value={supplierId}
            onChange={(e) => setSupplier(e.target.value)}
          >
            <option value="">{tr('اختر')}</option>
            {(suppliers.data ?? [])
              .filter((s) => s.isActive !== false)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.nameAr}
                </option>
              ))}
          </SelectField>
        )}
        {!contract ? <Link href="/purchases/suppliers">{tr('إضافة مورد جديد')}</Link> : null}
        <Field
          label={tr('وصف الأعمال')}
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        {!contract ? (
          <Field
            label={tr('تاريخ العقد')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        ) : null}
        <Field
          label={tr('نسبة المحتجز %')}
          inputMode="decimal"
          dir="ltr"
          value={retention}
          error={retentionOk ? null : tr('نسبة غير صحيحة')}
          onChange={(e) => setRetention(latin(e.target.value))}
        />
        {rows.map((r, i) => (
          <div className="t-line" key={r.id ?? `new-${i}`}>
            <div className="t-line-fields">
              <Field
                label={tr('وصف البند {n}', { n: i + 1 })}
                maxLength={500}
                value={r.description}
                onChange={(e) => set(i, { description: e.target.value })}
              />
              <Field
                label={tr('الكمية')}
                inputMode="decimal"
                dir="ltr"
                value={r.qty}
                onChange={(e) => set(i, { qty: latin(e.target.value) })}
              />
              <Field
                label={tr('سعر الوحدة')}
                inputMode="decimal"
                dir="ltr"
                value={r.unitPrice}
                onChange={(e) => set(i, { unitPrice: latin(e.target.value) })}
              />
            </div>
            {rows.length > 1 ? (
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                onClick={() => setRows(rows.filter((_, n) => n !== i))}
              >
                {tr('حذف البند')}
              </button>
            ) : null}
          </div>
        ))}
        <button
          type="button"
          className="t-btn t-btn-secondary"
          onClick={() => setRows([...rows, { description: '', qty: '1', unitPrice: '' }])}
        >
          {tr('إضافة بند')}
        </button>
        {contract ? (
          <SelectField
            label={tr('حالة العقد')}
            value={status}
            onChange={(e) => setStatus(e.target.value as 'active' | 'closed')}
          >
            <option value="active">{tr('جارٍ')}</option>
            <option value="closed">{tr('مغلق')}</option>
          </SelectField>
        ) : null}
      </div>
    </Dialog>
  );
}

/** A claim (how much of each line is done) or the release of what we held. */
function BillDialog({
  base,
  projectCode,
  contract,
  release,
  data,
  lists,
  onSetUp,
  onClose,
  onSaved,
}: {
  base: string;
  projectCode: string;
  contract: Contract;
  release: boolean;
  data: Data;
  lists?: Lists;
  onSetUp: () => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const { money } = useMoney();
  const [picked, setPicked] = useState<Partial<Target>>({});
  const [done, setDone] = useState<Record<string, string>>({});
  const [advance, setAdvance] = useState('');
  const [amount, setAmount] = useState('');
  const [ref, setRef] = useState(
    release ? '' : `SUB-${projectCode}-${contract.number}-${contract.nextClaimNumber}`,
  );
  const [result, setResult] = useState<{ invoiceId: string; posted: boolean; why?: string } | null>(
    null,
  );
  const { busy, error, run } = useAction();
  if (!lists) return null;

  const d = data.defaults;
  const zeroTaxId = d.zeroTaxCodeId ?? '';
  const taxes = release ? lists.taxes.filter((t) => Number(t.rate) === 0) : lists.taxes;
  const target: Target = {
    date: picked.date ?? today(),
    warehouseId: picked.warehouseId ?? d.warehouseId ?? '',
    itemId: picked.itemId ?? d.itemId ?? '',
    taxCodeId:
      picked.taxCodeId ?? (release || !data.vatRegistered ? zeroTaxId : (d.taxCodeId ?? '')),
  };
  const ready = Boolean(target.warehouseId && target.itemId && target.taxCodeId && ref.trim());
  const lines = contract.lines.flatMap((l) => {
    const typed = done[l.id];
    return typed !== undefined && QTY.test(typed) && compare(typed, l.claimedQty) !== 0
      ? [{ lineId: l.id, cumulativeQty: typed }]
      : [];
  });
  const linesOk = Object.values(done).every((v) => v === '' || QTY.test(v));
  const valid = release
    ? ready && PRICE.test(amount) && Number(amount) > 0
    : ready && linesOk && lines.length > 0 && (!advance || PRICE.test(advance));

  async function save() {
    await run(async () => {
      const body = { ...target, supplierRef: ref.trim() };
      const made = release
        ? await api<{ id: string }>(`${base}/${contract.id}/retention/release`, {
            method: 'POST',
            body: { ...body, amount },
          }).then((r) => r.id)
        : await api<{ invoiceId: string }>(`${base}/${contract.id}/claims`, {
            method: 'POST',
            body: { ...body, ...(Number(advance) > 0 ? { advance } : {}), lines },
          }).then((r) => r.invoiceId);
      let posted = false;
      let why: string | undefined;
      if (can(access, 'purchases.invoices.post')) {
        // The draft stands whatever the post answers; it is opened and posted from there.
        posted = await api<{ status: string }>(`/v1/purchases/invoices/${made}/post`, {
          method: 'POST',
        }).then(
          (p) => p.status === 'posted',
          (err: unknown) => {
            why = salesMessage(err);
            return false;
          },
        );
      }
      setResult({ invoiceId: made, posted, why });
    });
  }

  if (result) {
    return (
      <Dialog
        title={release ? tr('الإفراج عن المحتجز') : tr('مستخلص جديد')}
        onClose={onSaved}
        footer={
          <>
            <Link className="t-btn t-btn-primary" href={`/purchases/invoices/${result.invoiceId}`}>
              {tr('افتح الفاتورة')}
            </Link>
            <button type="button" className="t-btn t-btn-ghost" onClick={onSaved}>
              {tr('تم')}
            </button>
          </>
        }
      >
        <Alert
          tone="info"
          title={
            result.posted
              ? tr('اعتُمدت فاتورة المقاول.')
              : tr('حُفظت فاتورة المقاول مسودة، وتحتاج إلى من يعتمدها.')
          }
        >
          {result.why}
        </Alert>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={release ? tr('الإفراج عن المحتجز') : tr('مستخلص جديد')}
      onClose={onClose}
      wide
      footer={
        <button
          type="button"
          className="t-btn t-btn-primary"
          disabled={busy || !valid}
          onClick={() => void save()}
        >
          {release ? tr('فاتورة الإفراج عن المحتجز') : tr('احفظ المستخلص')}
        </button>
      }
    >
      <div className="t-stack">
        <Messages error={error} />
        {release ? (
          <Field
            label={tr('مبلغ الإفراج')}
            hint={tr('المتاح: {amount}', { amount: money(contract.retentionHeld) })}
            inputMode="decimal"
            dir="ltr"
            value={amount}
            onChange={(e) => setAmount(latin(e.target.value))}
          />
        ) : (
          <>
            <p className="t-muted">{tr('اكتب الكمية المنجزة حتى الآن من كل بند.')}</p>
            {contract.lines.map((l) => (
              <Field
                key={l.id}
                label={l.description}
                hint={tr('المنجز {done} من {qty}', { done: trim(l.claimedQty), qty: trim(l.qty) })}
                inputMode="decimal"
                dir="ltr"
                value={done[l.id] ?? trim(l.claimedQty)}
                onChange={(e) => setDone((p) => ({ ...p, [l.id]: latin(e.target.value) }))}
              />
            ))}
            {Number(contract.advanceAvailable) > 0 ? (
              <Field
                label={tr('خصم من الدفعة المقدمة')}
                hint={tr('المتاح: {amount}', { amount: money(contract.advanceAvailable) })}
                inputMode="decimal"
                dir="ltr"
                value={advance}
                onChange={(e) => setAdvance(latin(e.target.value))}
              />
            ) : null}
          </>
        )}
        <Field
          label={tr('رقم فاتورة المقاول')}
          maxLength={100}
          value={ref}
          onChange={(e) => setRef(e.target.value)}
        />
        <ClaimOptions
          target={target}
          onChange={(patch) => setPicked((p) => ({ ...p, ...patch }))}
          warehouses={lists.warehouses}
          taxes={taxes}
          services={lists.services}
          missing={!(target.warehouseId && target.itemId && target.taxCodeId)}
          bare={!lists.warehouses.length || !lists.services.length || !taxes.length}
          // The tax here is the subcontractor's, so no note about the company's own number.
          vatRegistered
          onSetUp={onSetUp}
        />
      </div>
    </Dialog>
  );
}
