'use client';

import { useState } from 'react';
import { add, sub } from '@trova/money';
import {
  AllocationTable,
  checkPicks,
  spread,
  type Picks,
} from '../../../../components/purchases/allocations';
import {
  AccountOptions,
  DialogButtons,
  Pending,
  errorText,
  exact,
  grid,
  loadAccounts,
  money,
  positive,
  useLoad,
} from '../../../../components/purchases/common';
import type {
  InvoiceRow,
  OpenInvoice,
  Payment,
  PaymentRow,
  Supplier,
} from '../../../../components/purchases/types';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { ApiError, api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';
import { VoucherPaper } from '../../../../components/purchases/paper';

interface Branch {
  id: string;
  nameAr: string;
  isActive: boolean;
}

interface PendingPayment {
  id: string;
  supplierId: string;
  amount: string;
  date: string;
  mine: boolean;
  approvalRequestId: string | null;
}

// Foreign invoices are paid in their own currency, which this screen cannot enter yet.
const openOf = async (supplierId: string) =>
  (
    await api<OpenInvoice[]>(`/v1/purchases/payments/open-invoices?supplierId=${supplierId}`)
  ).filter((i) => !i.currency);

export default function PaymentsPage() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const [supplierId, setSupplierId] = useState('');
  const [creating, setCreating] = useState(false);
  const [showing, setShowing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const suppliers = useLoad(() => api<Supplier[]>('/v1/purchases/suppliers?limit=200'));
  const search = useDocSearch();
  const fetchRows = (offset = 0) => {
    const p = new URLSearchParams({ limit: '200' });
    if (supplierId) p.set('supplierId', supplierId);
    if (offset) p.set('offset', String(offset));
    return api<PaymentRow[]>(search.url(`/v1/purchases/payments?${p}`));
  };
  const list = useLoad(() => fetchRows(), `${supplierId}|${search.key}`);
  const older = useMore(list.data, fetchRows);
  const waiting = useLoad(() =>
    api<PendingPayment[]>('/v1/purchases/payments/pending').catch((err: unknown) => {
      // A server from before payments could wait for approval answers 400 or 404.
      if (err instanceof ApiError && (err.status === 400 || err.status === 404)) return [];
      throw err;
    }),
  );
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  async function withdraw(requestId: string) {
    setWithdrawError(null);
    try {
      await api(`/v1/approvals/requests/${requestId}/cancel`, { method: 'POST', body: {} });
      waiting.reload();
    } catch (err) {
      setWithdrawError(errorText(err));
    }
  }
  const names = new Map(suppliers.data?.map((s) => [s.id, s.nameAr]));

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>سندات الصرف</h1>
          <p className="t-muted">
            {older.rows ? `${older.rows.length}${older.hasMore ? '+' : ''} سندًا` : ' '}
          </p>
        </div>
        {can(access, 'purchases.payments.create') ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => {
                setNotice(null);
                setCreating(true);
              }}
            >
              سند صرف جديد
            </button>
          </div>
        ) : null}
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      {waiting.error ? <Alert tone="bad" title={waiting.error} /> : null}
      {withdrawError ? <Alert tone="bad" title={withdrawError} /> : null}
      {waiting.data?.length ? (
        <section className="t-panel" aria-label="سندات بانتظار الموافقة">
          <div className="t-panel-h">
            <h2>بانتظار الموافقة</h2>
          </div>
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>التاريخ</th>
                  <th>المورد</th>
                  <th className="n">المبلغ</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {waiting.data.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>{names.get(r.supplierId) ?? ''}</td>
                    <td className="n t-num">{money(r.amount, currency)}</td>
                    <td>
                      {r.mine && r.approvalRequestId ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => withdraw(r.approvalRequestId!)}
                        >
                          سحب
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <select
            className="t-select"
            aria-label="تصفية حسب المورد"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">كل الموردين</option>
            {suppliers.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.nameAr}
              </option>
            ))}
          </select>
        </div>
        <DocSearch search={search} />
        {!older.rows ? (
          list.error ? (
            <Pending error={list.error} retry={list.reload} />
          ) : (
            <Loading />
          )
        ) : older.rows.length === 0 ? (
          <Empty title="لا توجد سندات صرف" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرقم</th>
                  <th>التاريخ</th>
                  <th>المورد</th>
                  <th className="n">المبلغ</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() => {
                          setNotice(null);
                          setShowing(r.id);
                        }}
                      >
                        <span className="t-num">{r.number}</span>
                      </button>
                    </td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>{names.get(r.supplierId) ?? ''}</td>
                    <td className="n t-num">{money(r.amount, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
      {creating ? (
        <NewPayment
          suppliers={suppliers.data ?? []}
          waiting={waiting.data ?? []}
          onClose={() => setCreating(false)}
          onSaved={(number) => {
            setCreating(false);
            setNotice(
              number
                ? `رُحّل سند الصرف برقم ${number}.`
                : 'أُرسل سند الصرف للموافقة، ويُرحَّل عند اعتماده.',
            );
            list.reload();
            waiting.reload();
          }}
        />
      ) : null}
      {showing ? (
        <PaymentDialog
          id={showing}
          names={names}
          onClose={() => setShowing(null)}
          onChanged={list.reload}
        />
      ) : null}
    </>
  );
}

function NewPayment({
  suppliers,
  waiting,
  onClose,
  onSaved,
}: {
  suppliers: Supplier[];
  waiting: PendingPayment[];
  onClose: () => void;
  onSaved: (number: string | null) => void;
}) {
  const currency = useSession().access.company.baseCurrency;
  // One id per dialog: a repeated click or retry returns the first payment, not a second one.
  const [requestId] = useState(() => crypto.randomUUID());
  const lookups = useLoad(async () => {
    const [branches, accounts] = await Promise.all([api<Branch[]>('/v1/branches'), loadAccounts()]);
    return { branches: branches.filter((b) => b.isActive), accounts };
  });
  const [supplierId, setSupplierId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [memo, setMemo] = useState('');
  const [picks, setPicks] = useState<Picks>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = useLoad<{ supplierId: string; rows: OpenInvoice[] }>(
    async () => ({ supplierId, rows: supplierId ? await openOf(supplierId) : [] }),
    supplierId,
  );
  const rows = open.data?.supplierId === supplierId ? open.data.rows : [];
  const branches = lookups.data?.branches ?? [];
  const branch = branchId || (branches.length === 1 ? branches[0]!.id : '');
  const paid = amount.trim();
  const amountOk = positive(paid) && exact(paid, currency);
  const alloc = checkPicks(picks, rows, amountOk ? paid : '0', currency);
  const valid = !!supplierId && !!branch && !!accountId && !!date && amountOk && alloc.ok;

  async function save() {
    if (!confirming) return setConfirming(true);
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string; number: string | null }>('/v1/purchases/payments', {
        method: 'POST',
        body: {
          requestId,
          supplierId,
          branchId: branch,
          accountId,
          date,
          amount: paid,
          reference: reference.trim() || undefined,
          memo: memo.trim() || undefined,
          allocations: alloc.rows,
        },
      });
      onSaved(r.number);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <Dialog
      wide
      title="سند صرف جديد"
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={save}
          disabled={busy || !valid}
          label={confirming ? 'تأكيد الصرف والترحيل' : 'ترحيل السند'}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!lookups.data ? (
        <Pending error={lookups.error} retry={lookups.reload} />
      ) : (
        <>
          <div style={grid}>
            <SelectField
              label="المورد"
              value={supplierId}
              onChange={(e) => {
                setSupplierId(e.target.value);
                setPicks({});
                setConfirming(false);
              }}
            >
              <option value="">اختر المورد</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} {s.nameAr}
                </option>
              ))}
            </SelectField>
            <SelectField label="الفرع" value={branch} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">اختر الفرع</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="حساب الصندوق أو البنك"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <AccountOptions accounts={lookups.data.accounts} types={['asset']} />
            </SelectField>
            <Field
              label="التاريخ"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <Field
              label="المبلغ"
              inputMode="decimal"
              dir="ltr"
              value={amount}
              error={paid && !amountOk ? 'مبلغ غير صحيح' : null}
              onChange={(e) => {
                setAmount(e.target.value);
                setConfirming(false);
              }}
            />
            <Field
              label="المرجع"
              value={reference}
              maxLength={100}
              onChange={(e) => setReference(e.target.value)}
            />
            <Field
              label="البيان"
              value={memo}
              maxLength={500}
              onChange={(e) => setMemo(e.target.value)}
            />
          </div>
          {waiting.some((w) => w.supplierId === supplierId) ? (
            <Alert
              tone="warn"
              title="لهذا المورد سندات صرف بانتظار الموافقة. تأكد ألا تكرر الدفع."
            />
          ) : null}
          {supplierId ? (
            open.error ? (
              <Alert tone="bad" title={open.error} />
            ) : (
              <>
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  disabled={!amountOk || rows.length === 0}
                  onClick={() => setPicks(spread(paid, rows))}
                >
                  توزيع على الأقدم استحقاقًا
                </button>
                <AllocationTable
                  open={rows}
                  picks={picks}
                  currency={currency}
                  onChange={(p) => {
                    setPicks(p);
                    setConfirming(false);
                  }}
                />
              </>
            )
          ) : null}
          <p className="t-muted" role="status">
            الموزّع {money(alloc.total, currency)}
            {amountOk && alloc.ok
              ? ` · يبقى دفعة مقدمة ${money(sub(paid, alloc.total), currency)}`
              : ''}
          </p>
          {confirming ? (
            <Alert
              tone="warn"
              title="يُرحَّل السند فورًا إن لم تشترط سياسة موافقة، وتصحيحه بعكسه فقط."
            />
          ) : null}
        </>
      )}
    </Dialog>
  );
}

function PaymentDialog({
  id,
  names,
  onClose,
  onChanged,
}: {
  id: string;
  names: Map<string, string>;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const loaded = useLoad(async () => {
    const p = await api<Payment>(`/v1/purchases/payments/${id}`);
    const [open, invoices] = await Promise.all([
      openOf(p.supplierId),
      api<InvoiceRow[]>(`/v1/purchases/invoices?supplierId=${p.supplierId}&limit=200`).catch(
        () => [] as InvoiceRow[],
      ),
    ]);
    return { p, open, numbers: new Map(invoices.map((i) => [i.id, i.number])) };
  }, id);
  const [mode, setMode] = useState<'view' | 'allocate' | 'reverse'>('view');
  const [picks, setPicks] = useState<Picks>({});
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const d = loaded.data;
  const p = d?.p;
  // A foreign payment is fully allocated; cash less the debt it settled is the FX difference.
  const unallocated =
    p && !p.currency ? sub(p.amount, add('0', ...p.allocations.map((a) => a.amount))) : '0';
  const foreign = p?.currency
    ? `دُفع للمورد ${money(p.fxAmount!, p.currency)} ${p.currency}. مبالغ الفواتير بعملة الشركة بسعر كل فاتورة، وفرقها عن المبلغ المصروف فرق صرف.`
    : null;
  const candidates = d
    ? d.open.filter((i) => !d.p.allocations.some((a) => a.invoiceId === i.id))
    : [];
  const alloc = checkPicks(picks, candidates, unallocated, currency);

  async function send(path: string, body: unknown, message: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/purchases/payments/${id}/${path}`, { method: 'POST', body });
      setDone(message);
      setMode('view');
      setPicks({});
      loaded.reload();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const footer =
    mode === 'allocate' ? (
      <DialogButtons
        onClose={() => setMode('view')}
        disabled={busy || !alloc.ok || alloc.rows.length === 0}
        label="حفظ التوزيع"
        onSave={() => void send('allocations', { allocations: alloc.rows }, 'حُفظ التوزيع.')}
      />
    ) : mode === 'reverse' ? (
      <DialogButtons
        onClose={() => setMode('view')}
        disabled={busy || !date || !reason.trim()}
        label="تأكيد عكس السند"
        onSave={() => void send('reverse', { date, reason: reason.trim() }, 'عُكس السند.')}
      />
    ) : (
      <>
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          إغلاق
        </button>
        {p ? (
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            طباعة
          </button>
        ) : null}
        {p && !p.reversal && can(access, 'purchases.payments.create') && positive(unallocated) ? (
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => setMode('allocate')}
          >
            توزيع الرصيد
          </button>
        ) : null}
        {p && !p.reversal && can(access, 'purchases.payments.reverse') ? (
          <button type="button" className="t-btn t-btn-danger" onClick={() => setMode('reverse')}>
            عكس السند
          </button>
        ) : null}
      </>
    );

  return (
    <Dialog wide title={p ? `سند صرف ${p.number}` : 'سند صرف'} onClose={onClose} footer={footer}>
      {error ? <Alert tone="bad" title={error} /> : null}
      {done ? <Alert tone="info" title={done} /> : null}
      {p ? (
        <VoucherPaper
          number={p.number}
          warning={p.reversal ? 'سند معكوس' : null}
          supplier={names.get(p.supplierId) ?? ''}
          date={p.date}
          amount={p.amount}
          currency={currency}
          reference={p.reference}
          memo={[p.memo, foreign].filter(Boolean).join(' · ') || null}
          unallocated={positive(unallocated) ? unallocated : null}
          settles={p.allocations.map((a) => ({
            number: d!.numbers.get(a.invoiceId) ?? a.invoiceId,
            amount: a.amount,
          }))}
        />
      ) : null}
      {!p ? (
        <Pending error={loaded.error} retry={loaded.reload} />
      ) : (
        <>
          <p>
            {names.get(p.supplierId) ?? ''} · {formatDate(p.date)} · المبلغ{' '}
            <b className="t-num">{money(p.amount, currency)}</b>
            {p.reference ? ` · ${p.reference}` : ''}
            {p.memo ? ` · ${p.memo}` : ''}
          </p>
          {foreign ? <Alert tone="info" title={foreign} /> : null}
          {p.reversal ? (
            <Alert tone="warn" title={`معكوس في ${formatDate(p.reversal.date)}`}>
              {p.reversal.reason}
            </Alert>
          ) : null}
          {mode === 'view' ? (
            <>
              {p.allocations.length ? (
                <ul>
                  {p.allocations.map((a) => (
                    <li key={a.invoiceId}>
                      فاتورة {d!.numbers.get(a.invoiceId) ?? a.invoiceId}:{' '}
                      <span className="t-num">{money(a.amount, currency)}</span>
                      {p.currency ? ` (${money(a.fxAmount!, p.currency)} ${p.currency})` : ''}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="t-muted">غير موزّع على فواتير.</p>
              )}
              {p.currency ? null : (
                <p className="t-muted">غير الموزّع {money(unallocated, currency)}</p>
              )}
            </>
          ) : null}
          {mode === 'allocate' ? (
            <AllocationTable
              open={candidates}
              picks={picks}
              currency={currency}
              onChange={setPicks}
            />
          ) : null}
          {mode === 'reverse' ? (
            <>
              <p>العكس يعيد المبلغ ويفتح الفواتير المسددة من جديد.</p>
              <Field
                label="تاريخ العكس"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
              <Field
                label="سبب العكس"
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
