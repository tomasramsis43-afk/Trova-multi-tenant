'use client';

import { add, compare, mul, sub } from '@trova/money';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import {
  WithholdingFields,
  withheldOf,
  type WithholdingValue,
} from '../../../../../components/accounting/withholding-field';
import { TaxChoices, taxInside } from '../../../../../components/sales/advance';
import {
  ChequeFields,
  chequeReady,
  type ChequeValue,
} from '../../../../../components/sales/cheque-fields';
import {
  AllocationTable,
  checkAllocations,
  spread,
  type Allocated,
} from '../../../../../components/sales/allocations';
import { money as foreignMoney } from '../../../../../components/purchases/common';
import { settledValue } from '../../../../../components/purchases/fx';
import { isExactAmount } from '../../../../../components/sales/amounts';
import {
  ConfirmDialog,
  fieldGrid,
  latin,
  Messages,
  useAction,
  useLoad,
  useMoney,
} from '../../../../../components/sales/common';
import {
  CUSTOMERS,
  customerLabel,
  findCustomer,
  useSearchList,
  type Customer,
  type OpenInvoice,
  receiptOptions,
} from '../../../../../components/sales/data';
import { Alert, Field, Loading, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { urlId } from '../../../../../lib/commands';
import { journeyOf } from '../../../../../lib/journey';
import { useSession } from '../../../../../lib/session';
import { today } from '../../../../../lib/ledger';
import { tr } from '../../../../../lib/i18n';

function Editor() {
  const router = useRouter();
  const params = useSearchParams();
  const { currency, money } = useMoney();
  const { access } = useSession();
  const grouped = journeyOf(access.company.sector) !== null;
  const invoiceParam = params.get('invoice');
  // Sent again after a lost answer, the server returns the first receipt instead of a second.
  const [requestId] = useState(() => crypto.randomUUID());
  const customers = useSearchList<Customer>(CUSTOMERS);
  const [customerId, setCustomerId] = useState(() => urlId(params.get('customer')));
  const [branchId, setBranchId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [cheque, setCheque] = useState<ChequeValue | null>(null);
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState(() => {
    const asked = params.get('amount') ?? '';
    return isExactAmount(asked, currency) ? asked : '';
  });
  const [reference, setReference] = useState('');
  const [withholding, setWithholding] = useState<WithholdingValue | null>(null);
  const [memo, setMemo] = useState('');
  /** Saudi: a tax code, 'none', or not answered yet. No default on purpose. */
  const [advanceTax, setAdvanceTax] = useState('');
  const [values, setValues] = useState<Allocated>({});
  /** Null until picked: the company's currency, unless only foreign invoices are open. */
  const [picked, setPicked] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useAction();

  // An id from the address that is nobody's is dropped; one past the first page is fetched.
  const searchCustomers = customers.search;
  useEffect(() => {
    const asked = urlId(params.get('customer'));
    if (!asked) return;
    let stop = false;
    findCustomer(asked)
      .then(async (c) => {
        if (stop) return;
        if (c) await searchCustomers(c.code);
        else setCustomerId((picked) => (picked === asked ? '' : picked));
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, []);

  const refs = useLoad(async () => {
    const {
      branches,
      accounts,
      withholdingRates = [],
      advanceTaxCodes = [],
    } = await receiptOptions();
    const active = branches.filter((b) => b.isActive);
    if (active.length === 1) setBranchId(active[0]!.id);
    const usable = accounts.filter(
      (a) =>
        a.type === 'asset' &&
        a.isActive &&
        a.isPostable &&
        !a.controlKind &&
        (!a.currency || a.currency === currency),
    );
    // Money goes to the cash box unless another account is picked, or the buyer paid by transfer.
    const box = usable.find((a) => a.code === (params.get('bank') ? '1102' : '1101'));
    if (box) setAccountId((id) => id || box.id);
    return { branches: active, withholdingRates, advanceTaxCodes, accounts: usable };
  }, 'refs');
  const open = useLoad(async () => {
    if (!customerId) return null;
    const all = await api<OpenInvoice[]>(
      `/v1/sales/receipts/open-invoices?customerId=${customerId}`,
    );
    const target = all.find((i) => i.id === invoiceParam);
    if (target) {
      setPicked(target.currency ?? '');
      setValues({ [target.id]: target.fxOpen ?? target.open });
      // What came in for a foreign invoice is for the user to say: its book value is not it.
      if (!target.currency) setAmount((a) => a || target.open);
    }
    return { customerId, list: all };
  }, customerId);
  const all = open.data?.customerId === customerId ? open.data.list : null;
  const foreignOnes = [...new Set((all ?? []).flatMap((i) => (i.currency ? [i.currency] : [])))];
  const onlyForeign = Boolean(all?.length) && all!.every((i) => i.currency);
  const chosen = picked ?? (onlyForeign ? foreignOnes[0]! : '');
  const foreign = foreignOnes.includes(chosen) ? chosen : '';
  // One receipt, one currency. On a foreign one the amounts set against invoices are foreign.
  const invoices =
    all &&
    (foreign
      ? all.filter((i) => i.currency === foreign).map((i) => ({ ...i, open: i.fxOpen! }))
      : all.filter((i) => !i.currency));

  const amountOk = isExactAmount(amount, currency);
  const tax = withheldOf(refs.data?.withholdingRates ?? [], withholding, amount, currency);
  // What the invoices are settled by: the cash and what was held from it.
  const gross = amountOk ? tax.gross : '0';
  const check = checkAllocations(
    invoices ?? [],
    values,
    foreign || currency,
    foreign ? add('0', ...(invoices ?? []).map((i) => i.open)) : gross,
    date,
  );
  const typed = foreign && check.valid && compare(check.sum, '0') > 0;
  // What the books hold for the part being paid; the cash differs from it by the FX result.
  const settled = typed
    ? add(
        '0',
        ...check.allocations.map((a) => {
          const inv = all!.find((i) => i.id === a.invoiceId)!;
          return settledValue(inv.open, inv.fxOpen!, a.amount, currency);
        }),
      )
    : '0';
  const diff = typed && amountOk ? sub(amount, settled) : '0';
  const unusual = compare(mul(diff.replace(/^-/, ''), '100'), mul(settled, '5')) > 0;
  // Money received before there is an invoice for it: its VAT is due now.
  const advance = amountOk && check.valid ? sub(gross, check.sum) : '0';
  const askTax =
    Boolean(refs.data?.advanceTaxCodes.length && invoices) &&
    !foreign &&
    !cheque &&
    compare(advance, '0') > 0;
  const taxCode = askTax ? refs.data!.advanceTaxCodes.find((c) => c.id === advanceTax) : undefined;
  const unanswered = askTax && !taxCode && advanceTax !== 'none';
  const valid =
    !unanswered &&
    Boolean(customerId && branchId && date) &&
    (cheque ? chequeReady(cheque) && !foreign : Boolean(accountId)) &&
    amountOk &&
    check.valid &&
    (!foreign || typed) &&
    (!withholding || (!foreign && !cheque && tax.ok && compare(check.sum, gross) === 0));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setAgreed(false);
    setAsking(true);
  }

  async function save() {
    await run(async () => {
      const r = await api<{ id: string }>('/v1/sales/receipts', {
        method: 'POST',
        body: {
          requestId,
          customerId,
          branchId,
          ...(cheque ? { cheque } : { accountId }),
          date,
          amount,
          ...(withholding ? { withholding } : {}),
          ...(taxCode ? { advanceTaxCodeId: taxCode.id } : {}),
          ...(foreign ? { currency: foreign, fxAmount: check.sum } : {}),
          ...(reference.trim() ? { reference: reference.trim() } : {}),
          ...(memo.trim() ? { memo: memo.trim() } : {}),
          allocations: foreign
            ? check.allocations.map((a) => ({ invoiceId: a.invoiceId, fxAmount: a.amount }))
            : check.allocations,
        },
      });
      router.push(`/sales/receipts/${r.id}`);
    });
    setAsking(false);
  }

  if (!refs.data) return refs.error ? <Alert tone="bad" title={refs.error} /> : <Loading />;

  return (
    <form onSubmit={submit}>
      <div className="t-ph">
        <h1>{tr('سند قبض جديد')}</h1>
      </div>
      <Messages error={error ?? customers.error ?? open.error} />
      <section className="t-panel">
        <div className="t-panel-b" style={fieldGrid}>
          <Field
            label={tr('بحث عن عميل')}
            maxLength={100}
            onChange={(e) => void customers.search(e.target.value)}
          />
          <SelectField
            label={tr('العميل')}
            value={customerId}
            required
            onChange={(e) => {
              setCustomerId(e.target.value);
              setValues({});
              setPicked(null);
            }}
          >
            <option value="">{tr('اختر العميل')}</option>
            {customers.rows.map((c) => (
              <option key={c.id} value={c.id}>
                {customerLabel(c)}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={tr('الفرع')}
            value={branchId}
            required
            onChange={(e) => setBranchId(e.target.value)}
          >
            <option value="">{tr('اختر الفرع')}</option>
            {refs.data.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} {b.nameAr}
              </option>
            ))}
          </SelectField>
          <ChequeFields value={cheque} onChange={setCheque} />
          <SelectField
            disabled={!!cheque}
            label={tr('الصندوق أو البنك')}
            value={accountId}
            required={!cheque}
            onChange={(e) => setAccountId(e.target.value)}
          >
            <option value="">{tr('اختر الحساب')}</option>
            <AccountChoices accounts={refs.data.accounts} grouped={grouped} />
          </SelectField>
          <Field
            label={tr('التاريخ')}
            type="date"
            value={date}
            required
            error={check.early ? tr('قبل تاريخ إحدى الفواتير الموزع عليها') : null}
            onChange={(e) => setDate(e.target.value)}
          />
          {foreignOnes.length ? (
            <SelectField
              label={tr('عملة الفواتير المحصّلة')}
              value={foreign}
              onChange={(e) => {
                setPicked(e.target.value);
                setValues({});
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
                ? tr('المبلغ المقبوض بعملة الشركة ({currency})', { currency })
                : tr('المبلغ ({currency})', { currency })
            }
            hint={
              foreign
                ? tr(
                    'ما دخل الصندوق أو البنك مقابل الفواتير فقط. مصاريف البنك تُسجل بسند مصروف منفصل.',
                  )
                : undefined
            }
            dir="ltr"
            inputMode="decimal"
            value={amount}
            required
            error={amount && !amountOk ? tr('مبلغ غير صحيح') : null}
            onChange={(e) => setAmount(latin(e.target.value))}
          />
          <WithholdingFields
            rates={refs.data.withholdingRates}
            value={withholding}
            onChange={setWithholding}
            withheld={tax.withheld}
          />
          <Field
            label={tr('المرجع')}
            maxLength={100}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
          <Field
            label={tr('ملاحظات')}
            maxLength={500}
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
          />
        </div>
        {!customerId ? null : !invoices ? (
          open.error ? null : (
            <Loading />
          )
        ) : invoices.length === 0 ? (
          <Alert
            tone="info"
            title={
              foreignOnes.length
                ? tr(
                    'لا توجد فواتير مفتوحة بعملة الشركة. المبلغ دفعة مقدمة ولا يوزَّع على الفواتير الأجنبية.',
                  )
                : tr('لا توجد فواتير مفتوحة: يُسجَّل المبلغ دفعة مقدمة.')
            }
          />
        ) : foreign ? (
          <>
            <p className="t-panel-b t-muted">
              {tr('اكتب المبلغ المدفوع من كل فاتورة بعملة {foreign}.', { foreign })}
            </p>
            <AllocationTable
              open={invoices}
              values={values}
              onChange={setValues}
              foreign={foreign}
            />
            <p className="t-panel-b t-muted" role="status">
              {tr('المحصّل')} {foreignMoney(check.sum, foreign)} {foreign}
              {typed && amountOk
                ? tr(' · قيمته على الدفاتر {amount} {currency} · {value}', {
                    amount: money(settled),
                    currency,
                    value:
                      compare(diff, '0') === 0
                        ? tr('بلا فرق صرف')
                        : compare(diff, '0') > 0
                          ? tr('ربح فرق صرف {amount}', { amount: money(diff) })
                          : tr('خسارة فرق صرف {amount}', { amount: money(diff.slice(1)) }),
                  })
                : ''}
            </p>
          </>
        ) : (
          <>
            <AllocationTable open={invoices} values={values} onChange={setValues} />
            <div className="t-panel-b t-row">
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                disabled={!amountOk}
                onClick={() => setValues(spread(invoices, gross))}
              >
                {tr('توزيع على الأقدم')}
              </button>
              <span className={`t-push t-num ${check.valid ? '' : 't-error'}`}>
                {tr('الموزع')} {money(check.sum)}
                {amountOk
                  ? tr(' · غير الموزع {amount}', { amount: money(sub(gross, check.sum)) })
                  : ''}
              </span>
            </div>
          </>
        )}
        {askTax ? (
          <div className="t-panel-b">
            <SelectField
              label={tr('ضريبة المبلغ المقدم')}
              value={advanceTax}
              required
              error={unanswered ? tr('اختر ضريبة المبلغ المقدم قبل الحفظ.') : null}
              onChange={(e) => setAdvanceTax(e.target.value)}
            >
              <option value="">{tr('اختر')}</option>
              <TaxChoices codes={refs.data.advanceTaxCodes} />
              <option value="none">{tr('بدون ضريبة (مبلغ ضمان مسترد أو مبلغ زائد)')}</option>
            </SelectField>
            <p className="t-muted">
              {tr('تستحق ضريبة القيمة المضافة على المبلغ المستلم مقدمًا من تاريخ استلامه.')}
            </p>
            {taxCode ? (
              <p role="status">
                {tr('المبلغ المقدم {amount} {currency}، منه ضريبة {tax}', {
                  amount: money(advance),
                  currency,
                  tax: money(taxInside(advance, taxCode.rate, currency)),
                })}
              </p>
            ) : null}
          </div>
        ) : null}
        <div className="t-panel-f">
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            {tr('حفظ وترحيل')}
          </button>
          <Link href="/sales/receipts" className="t-btn t-btn-ghost">
            {tr('إلغاء')}
          </Link>
        </div>
      </section>
      {asking ? (
        <ConfirmDialog
          title={tr('ترحيل سند القبض')}
          confirm={tr('تأكيد القبض')}
          busy={busy || (unusual && !agreed)}
          onClose={() => setAsking(false)}
          onConfirm={() => void save()}
        >
          {tr('سيُسجَّل قبض {amount} {currency} ويُرحَّل قيده مباشرة.', {
            amount: money(amount),
            currency,
          })}
          {taxCode ? ` ${tr('وتصدر فاتورة دفعة مقدمة بالمبلغ غير الموزع.')}` : ''}
          {unusual ? (
            <label className="t-row">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
              />
              {tr('المبلغ يختلف عن قيمة الفواتير على الدفاتر بأكثر من 5%: راجعته وهو صحيح')}
            </label>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </form>
  );
}

/** Cash and bank (codes 1101, 1102 and under them) before the rest, when asked to. */
function AccountChoices({
  accounts,
  grouped,
}: {
  accounts: { id: string; code: string; nameAr: string }[];
  grouped: boolean;
}) {
  const options = (list: typeof accounts) =>
    list.map((a) => (
      <option key={a.id} value={a.id}>
        {a.code} {a.nameAr}
      </option>
    ));
  if (!grouped) return <>{options(accounts)}</>;
  const money = accounts.filter((a) => /^110[12]/.test(a.code));
  const others = accounts.filter((a) => !money.includes(a));
  return (
    <>
      {options(money)}
      {others.length ? <optgroup label={tr('حسابات أخرى')}>{options(others)}</optgroup> : null}
    </>
  );
}

/** A new address is a new form. */
function Addressed() {
  return <Editor key={useSearchParams().toString()} />;
}

export default function NewReceiptPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Addressed />
    </Suspense>
  );
}
