'use client';

import type { Account } from '../../../../lib/types';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { urlId } from '../../../../lib/commands';
import { add, compare, mul, sub } from '@trova/money';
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
import { settledValue } from '../../../../components/purchases/fx';
import type {
  InvoiceRow,
  OpenInvoice,
  Payment,
  PaymentRow,
  Supplier,
} from '../../../../components/purchases/types';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { ApiError, api } from '../../../../lib/api';
import {
  WithholdingFields,
  withheldOf,
  type WithholdingRate,
  type WithholdingValue,
} from '../../../../components/accounting/withholding-field';
import {
  ChequeFields,
  chequeReady,
  type ChequeValue,
} from '../../../../components/sales/cheque-fields';
import { formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { MoreRows, useMore } from '../../../../components/paged';
import { DocSearch, useDocSearch } from '../../../../components/doc-search';
import { VoucherPaper } from '../../../../components/purchases/paper';
import { tr } from '../../../../lib/i18n';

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

const openOf = (supplierId: string) =>
  api<OpenInvoice[]>(`/v1/purchases/payments/open-invoices?supplierId=${supplierId}`);

function Payments() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const [supplierId, setSupplierId] = useState('');
  // «دفع لمورد» and «ادفع» open a new voucher, the latter for the supplier of one invoice.
  const asked = useSearchParams();
  const askedNew = asked.get('new') === '1';
  const askedInvoice = urlId(asked.get('invoice'));
  const [creating, setCreating] = useState(
    () => askedNew && can(access, 'purchases.payments.create'),
  );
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
          <h1>{tr('سندات الصرف')}</h1>
          <p className="t-muted">
            {older.rows
              ? tr(
                  '{n}{value} سندًا',
                  { n: older.rows.length, value: older.hasMore ? '+' : '' },
                  older.rows.length === 1 ? 'one' : undefined,
                )
              : ' '}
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
              {tr('سند صرف جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      {waiting.error ? <Alert tone="bad" title={waiting.error} /> : null}
      {withdrawError ? <Alert tone="bad" title={withdrawError} /> : null}
      {waiting.data?.length ? (
        <section className="t-panel" aria-label={tr('سندات بانتظار الموافقة')}>
          <div className="t-panel-h">
            <h2>{tr('بانتظار الموافقة')}</h2>
          </div>
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('المورد')}</th>
                  <th className="n">{tr('المبلغ')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {waiting.data.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('التاريخ')} className="t-num">
                      {formatDate(r.date)}
                    </td>
                    <td data-label={tr('المورد')} className="c-wide">
                      {names.get(r.supplierId) ?? ''}
                    </td>
                    <td data-label={tr('المبلغ')} className="n t-num">
                      {money(r.amount, currency)}
                    </td>
                    <td className="c-wide">
                      {r.mine && r.approvalRequestId ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => withdraw(r.approvalRequestId!)}
                        >
                          {tr('سحب')}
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
            aria-label={tr('تصفية حسب المورد')}
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">{tr('كل الموردين')}</option>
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
          <Empty title={tr('لا توجد سندات صرف')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('المورد')}</th>
                  <th className="n">{tr('المبلغ')}</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('الرقم')}>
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
                    <td data-label={tr('التاريخ')} className="t-num">
                      {formatDate(r.date)}
                    </td>
                    <td data-label={tr('المورد')} className="c-wide">
                      {names.get(r.supplierId) ?? ''}
                    </td>
                    <td data-label={tr('المبلغ')} className="n t-num">
                      {money(r.amount, currency)}
                      {r.currency ? (
                        <span className="t-sub">
                          {money(r.fxAmount!, r.currency)} {r.currency}
                        </span>
                      ) : null}
                    </td>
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
          invoiceId={askedInvoice}
          waiting={waiting.data ?? []}
          onClose={() => setCreating(false)}
          onSaved={(number) => {
            setCreating(false);
            setNotice(
              number
                ? tr('رُحّل سند الصرف برقم {number}.', { number })
                : tr('أُرسل سند الصرف للموافقة، ويُرحَّل عند اعتماده.'),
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

/** An invoice of a branch outside the reader's comes without its id. */
const invoiceName = (numbers: Map<string, string | null>, id: string | null) =>
  id ? (numbers.get(id) ?? id) : tr('في فرع آخر');

/** The branches and accounts a payment picks from, for users without those screens too. */
async function paymentOptions(): Promise<{
  branches: Branch[];
  accounts: Account[];
  withholdingRates?: WithholdingRate[];
}> {
  const usable = (list: Account[]) =>
    list.filter((a) => a.isPostable && a.isActive && !a.controlKind);
  const active = (list: Branch[]) => list.filter((b) => b.isActive);
  try {
    const found = await api<{
      branches: Branch[];
      accounts: Account[];
      withholdingRates?: WithholdingRate[];
    }>('/v1/purchases/payments/options');
    if (Array.isArray(found.branches) && Array.isArray(found.accounts)) {
      return {
        branches: active(found.branches),
        accounts: usable(found.accounts),
        withholdingRates: found.withholdingRates,
      };
    }
  } catch {
    // A server that has not been redeployed yet: the two lists it is made of.
  }
  const [branches, accounts] = await Promise.all([api<Branch[]>('/v1/branches'), loadAccounts()]);
  return { branches: active(branches), accounts };
}

function NewPayment({
  suppliers,
  invoiceId,
  waiting,
  onClose,
  onSaved,
}: {
  suppliers: Supplier[];
  /** Pay the supplier of this invoice. */
  invoiceId: string;
  waiting: PendingPayment[];
  onClose: () => void;
  onSaved: (number: string | null) => void;
}) {
  const currency = useSession().access.company.baseCurrency;
  // One id per dialog: a repeated click or retry returns the first payment, not a second one.
  const [requestId] = useState(() => crypto.randomUUID());
  const lookups = useLoad(paymentOptions);
  const [supplierId, setSupplierId] = useState('');
  useEffect(() => {
    if (!invoiceId) return;
    let stop = false;
    api<{ supplierId?: string }>(`/v1/purchases/invoices/${invoiceId}`).then(
      (i) => !stop && i.supplierId && setSupplierId((picked) => picked || i.supplierId!),
      () => undefined,
    );
    return () => {
      stop = true;
    };
  }, [invoiceId]);
  const [branchId, setBranchId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [cheque, setCheque] = useState<ChequeValue | null>(null);
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [withholding, setWithholding] = useState<WithholdingValue | null>(null);
  const [memo, setMemo] = useState('');
  const [picks, setPicks] = useState<Picks>({});
  /** Null until picked: the company's currency, unless only foreign invoices are open. */
  const [picked, setPicked] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = useLoad<{ supplierId: string; rows: OpenInvoice[] }>(
    async () => ({ supplierId, rows: supplierId ? await openOf(supplierId) : [] }),
    supplierId,
  );
  const all = open.data?.supplierId === supplierId ? open.data.rows : [];
  const foreignOnes = [...new Set(all.flatMap((i) => (i.currency ? [i.currency] : [])))];
  const onlyForeign = all.length > 0 && all.every((i) => i.currency);
  const chosen = picked ?? (onlyForeign ? foreignOnes[0]! : '');
  const foreign = foreignOnes.includes(chosen) ? chosen : '';
  // One voucher, one currency. On a foreign one the amounts set against invoices are foreign.
  const rows = foreign
    ? all.filter((i) => i.currency === foreign).map((i) => ({ ...i, open: i.fxOpen! }))
    : all.filter((i) => !i.currency);
  const branches = lookups.data?.branches ?? [];
  const branch = branchId || (branches.length === 1 ? branches[0]!.id : '');
  // The cash box unless another account is picked.
  const account = accountId || (lookups.data?.accounts.find((a) => a.code === '1101')?.id ?? '');
  const paid = amount.trim();
  const amountOk = positive(paid) && exact(paid, currency);
  const rates = lookups.data?.withholdingRates ?? [];
  const tax = withheldOf(rates, withholding, paid, currency);
  // What the invoices are settled by: the cash and what was held from it.
  const gross = amountOk ? tax.gross : '0';
  const alloc = checkPicks(
    picks,
    rows,
    foreign ? add('0', ...rows.map((r) => r.open)) : gross,
    foreign || currency,
  );
  // What the books hold for the part being paid; the cash differs from it by the FX result.
  const settled =
    foreign && alloc.ok
      ? add(
          '0',
          ...alloc.rows.map((a) => {
            const inv = all.find((i) => i.id === a.invoiceId)!;
            return settledValue(inv.open, inv.fxOpen!, a.amount, currency);
          }),
        )
      : '0';
  const diff = foreign && amountOk && positive(alloc.total) ? sub(paid, settled) : '0';
  const unusual = compare(mul(diff.replace(/^-/, ''), '100'), mul(settled, '5')) > 0;
  const valid =
    !!supplierId &&
    !!branch &&
    (cheque ? chequeReady(cheque) : !!account) &&
    !!date &&
    amountOk &&
    alloc.ok &&
    (!foreign || alloc.rows.length > 0) &&
    (!withholding || (!foreign && !cheque && tax.ok && compare(alloc.total, gross) === 0));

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
          ...(cheque ? { cheque } : { accountId: account }),
          date,
          amount: paid,
          ...(withholding ? { withholding } : {}),
          ...(foreign ? { currency: foreign, fxAmount: alloc.total } : {}),
          reference: reference.trim() || undefined,
          memo: memo.trim() || undefined,
          allocations: foreign
            ? alloc.rows.map((a) => ({ invoiceId: a.invoiceId, fxAmount: a.amount }))
            : alloc.rows,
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
      title={tr('سند صرف جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={save}
          disabled={busy || !valid || (confirming && unusual && !agreed)}
          label={confirming ? tr('تأكيد الصرف والترحيل') : tr('ترحيل السند')}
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
              label={tr('المورد')}
              value={supplierId}
              onChange={(e) => {
                setSupplierId(e.target.value);
                setPicks({});
                setPicked(null);
                setConfirming(false);
              }}
            >
              <option value="">{tr('اختر المورد')}</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} {s.nameAr}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={tr('الفرع')}
              value={branch}
              onChange={(e) => setBranchId(e.target.value)}
            >
              <option value="">{tr('اختر الفرع')}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </SelectField>
            <ChequeFields value={cheque} onChange={setCheque} />
            <SelectField
              disabled={!!cheque}
              label={tr('حساب الصندوق أو البنك')}
              value={account}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <AccountOptions accounts={lookups.data.accounts} types={['asset']} moneyFirst />
            </SelectField>
            <Field
              label={tr('التاريخ')}
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            {foreignOnes.length ? (
              <SelectField
                label={tr('عملة الفواتير المسددة')}
                value={foreign}
                onChange={(e) => {
                  setPicked(e.target.value);
                  setPicks({});
                  setConfirming(false);
                }}
              >
                <option value="">
                  {currency} {tr('(عملة الشركة)')}
                </option>
                {foreignOnes.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <Field
              label={
                foreign
                  ? tr('المبلغ المصروف بعملة الشركة ({currency})', { currency })
                  : tr('المبلغ')
              }
              hint={
                foreign
                  ? tr(
                      'ما خرج من الصندوق أو البنك مقابل الفواتير فقط. مصاريف البنك تُسجل بسند مصروف منفصل.',
                    )
                  : undefined
              }
              inputMode="decimal"
              dir="ltr"
              value={amount}
              error={paid && !amountOk ? tr('مبلغ غير صحيح') : null}
              onChange={(e) => {
                setAmount(e.target.value);
                setAgreed(false);
                setConfirming(false);
              }}
            />
            <WithholdingFields
              rates={rates}
              value={withholding}
              onChange={(v) => {
                setWithholding(v);
                setConfirming(false);
              }}
              withheld={tax.withheld}
            />
            <Field
              label={tr('المرجع')}
              value={reference}
              maxLength={100}
              onChange={(e) => setReference(e.target.value)}
            />
            <Field
              label={tr('البيان')}
              value={memo}
              maxLength={500}
              onChange={(e) => setMemo(e.target.value)}
            />
          </div>
          {waiting.some((w) => w.supplierId === supplierId) ? (
            <Alert
              tone="warn"
              title={tr('لهذا المورد سندات صرف بانتظار الموافقة. تأكد ألا تكرر الدفع.')}
            />
          ) : null}
          {supplierId ? (
            open.error ? (
              <Alert tone="bad" title={open.error} />
            ) : (
              <>
                {foreign ? (
                  <p className="t-muted">
                    {tr('اكتب المبلغ المدفوع من كل فاتورة بعملة {foreign}.', { foreign })}
                  </p>
                ) : (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    disabled={!amountOk || rows.length === 0}
                    onClick={() => setPicks(spread(gross, rows))}
                  >
                    {tr('توزيع على الأقدم استحقاقًا')}
                  </button>
                )}
                {amountOk &&
                rows.length &&
                !foreign &&
                !withholding &&
                alloc.ok &&
                !alloc.rows.length ? (
                  <Alert
                    tone="warn"
                    title={tr(
                      'لم تختر أي فاتورة، فيُسجَّل المبلغ دفعة مقدمة وتبقى الفواتير غير مسددة.',
                    )}
                  />
                ) : null}
                <AllocationTable
                  open={rows}
                  picks={picks}
                  currency={foreign || currency}
                  onChange={(p) => {
                    setPicks(p);
                    setAgreed(false);
                    setConfirming(false);
                  }}
                />
              </>
            )
          ) : null}
          {foreign ? (
            <p className="t-muted" role="status">
              {tr('المسدد')} {money(alloc.total, foreign)} {foreign}
              {amountOk && alloc.ok && positive(alloc.total)
                ? tr(' · قيمته على الدفاتر {amount} {currency} · {value}', {
                    amount: money(settled, currency),
                    currency,
                    value:
                      compare(diff, '0') === 0
                        ? tr('بلا فرق صرف')
                        : compare(diff, '0') > 0
                          ? tr('خسارة فرق صرف {amount}', { amount: money(diff, currency) })
                          : tr('ربح فرق صرف {amount}', { amount: money(diff.slice(1), currency) }),
                  })
                : ''}
            </p>
          ) : (
            <p className="t-muted" role="status">
              {tr('الموزّع')} {money(alloc.total, currency)}
              {amountOk && alloc.ok
                ? tr(' · يبقى دفعة مقدمة {amount}', {
                    amount: money(sub(gross, alloc.total), currency),
                  })
                : ''}
            </p>
          )}
          {confirming && unusual ? (
            <Alert
              tone="warn"
              title={tr('المبلغ المصروف يختلف عن قيمة الفواتير على الدفاتر بأكثر من 5%.')}
            >
              <label className="t-row">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                />
                {tr('راجعت المبلغ وهو صحيح')}
              </label>
            </Alert>
          ) : null}
          {confirming ? (
            <Alert
              tone="warn"
              title={tr('يُرحَّل السند فورًا إن لم تشترط سياسة موافقة، وتصحيحه بعكسه فقط.')}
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
    p && !p.currency
      ? sub(add(p.amount, p.withheld ?? '0'), add('0', ...p.allocations.map((a) => a.amount)))
      : '0';
  const foreign = p?.currency
    ? tr(
        'دُفع للمورد {amount} {currency}. مبالغ الفواتير بعملة الشركة بسعر كل فاتورة، وفرقها عن المبلغ المصروف فرق صرف.',
        { amount: money(p.fxAmount!, p.currency), currency: p.currency },
      )
    : null;
  // An advance is company currency: it cannot be set against a foreign invoice.
  const candidates = d
    ? d.open.filter((i) => !i.currency && !d.p.allocations.some((a) => a.invoiceId === i.id))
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
        label={tr('حفظ التوزيع')}
        onSave={() => void send('allocations', { allocations: alloc.rows }, tr('حُفظ التوزيع.'))}
      />
    ) : mode === 'reverse' ? (
      <DialogButtons
        onClose={() => setMode('view')}
        disabled={busy || !date || !reason.trim()}
        label={tr('تأكيد عكس السند')}
        onSave={() => void send('reverse', { date, reason: reason.trim() }, tr('عُكس السند.'))}
      />
    ) : (
      <>
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إغلاق')}
        </button>
        {p ? (
          <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
            {tr('طباعة', undefined, 'action')}
          </button>
        ) : null}
        {p && !p.reversal && can(access, 'purchases.payments.create') && positive(unallocated) ? (
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => setMode('allocate')}
          >
            {tr('توزيع الرصيد')}
          </button>
        ) : null}
        {p && !p.reversal && can(access, 'purchases.payments.reverse') ? (
          <button type="button" className="t-btn t-btn-danger" onClick={() => setMode('reverse')}>
            {tr('عكس السند', undefined, 'payment')}
          </button>
        ) : null}
      </>
    );

  return (
    <Dialog
      wide
      title={p ? tr('سند صرف {number}', { number: p.number }) : tr('سند صرف')}
      onClose={onClose}
      footer={footer}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {done ? <Alert tone="info" title={done} /> : null}
      {p ? (
        <VoucherPaper
          number={p.number}
          warning={p.reversal ? 'سند معكوس' : null} // i18n-ignore
          supplier={names.get(p.supplierId) ?? ''}
          date={p.date}
          amount={p.amount}
          currency={currency}
          reference={p.reference}
          memo={[p.memo, foreign].filter(Boolean).join(' · ') || null}
          unallocated={positive(unallocated) ? unallocated : null}
          settles={p.allocations.map((a) => ({
            number: invoiceName(d!.numbers, a.invoiceId),
            amount: a.amount,
          }))}
        />
      ) : null}
      {!p ? (
        <Pending error={loaded.error} retry={loaded.reload} />
      ) : (
        <>
          <p>
            {names.get(p.supplierId) ?? ''} · {formatDate(p.date)} {tr('· المبلغ')}{' '}
            <b className="t-num">{money(p.amount, currency)}</b>
            {Number(p.withheld) ? ` · ${tr('ضريبة مستقطعة:')} ${money(p.withheld!, currency)}` : ''}
            {p.reference ? ` · ${p.reference}` : ''}
            {p.memo ? ` · ${p.memo}` : ''}
          </p>
          {foreign ? <Alert tone="info" title={foreign} /> : null}
          {p.reversal ? (
            <Alert tone="warn" title={tr('معكوس في {date}', { date: formatDate(p.reversal.date) })}>
              {p.reversal.reason}
            </Alert>
          ) : null}
          {mode === 'view' ? (
            <>
              {p.allocations.length ? (
                <ul>
                  {p.allocations.map((a, i) => (
                    <li key={a.invoiceId ?? i}>
                      {tr('فاتورة')} {invoiceName(d!.numbers, a.invoiceId)}:{' '}
                      <span className="t-num">{money(a.amount, currency)}</span>
                      {p.currency ? ` (${money(a.fxAmount!, p.currency)} ${p.currency})` : ''}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="t-muted">{tr('غير موزّع على فواتير.')}</p>
              )}
              {p.currency ? null : (
                <p className="t-muted">
                  {tr('غير الموزّع')} {money(unallocated, currency)}
                </p>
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
              <p>{tr('العكس يعيد المبلغ ويفتح الفواتير المسددة من جديد.')}</p>
              <Field
                label={tr('تاريخ العكس')}
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
              <Field
                label={tr('سبب العكس')}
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

export default function PaymentsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Payments />
    </Suspense>
  );
}
