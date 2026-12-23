'use client';

import { sub } from '@trova/money';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
import {
  AllocationTable,
  checkAllocations,
  spread,
  type Allocated,
} from '../../../../../components/sales/allocations';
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
} from '../../../../../components/sales/data';
import { Alert, Field, Loading, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { urlId } from '../../../../../lib/commands';
import { today } from '../../../../../lib/ledger';
import type { Account, BranchView } from '../../../../../lib/types';

const FOREIGN_HIDDEN = 'فواتير هذا العميل بعملة أجنبية لا تظهر هنا: تحصيلها غير متاح بعد.';

function Editor() {
  const router = useRouter();
  const params = useSearchParams();
  const { currency, money } = useMoney();
  const invoiceParam = params.get('invoice');
  // Sent again after a lost answer, the server returns the first receipt instead of a second.
  const [requestId] = useState(() => crypto.randomUUID());
  const customers = useSearchList<Customer>(CUSTOMERS);
  const [customerId, setCustomerId] = useState(() => urlId(params.get('customer')));
  const [branchId, setBranchId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(today());
  const [amount, setAmount] = useState(() => {
    const asked = params.get('amount') ?? '';
    return isExactAmount(asked, currency) ? asked : '';
  });
  const [reference, setReference] = useState('');
  const [memo, setMemo] = useState('');
  const [values, setValues] = useState<Allocated>({});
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
    const [branches, accounts] = await Promise.all([
      api<BranchView[]>('/v1/branches'),
      api<Account[]>('/v1/accounting/accounts'),
    ]);
    const active = branches.filter((b) => b.isActive);
    if (active.length === 1) setBranchId(active[0]!.id);
    return {
      branches: active,
      accounts: accounts.filter(
        (a) =>
          a.type === 'asset' &&
          a.isActive &&
          a.isPostable &&
          !a.controlKind &&
          (!a.currency || a.currency === currency),
      ),
    };
  }, 'refs');
  const open = useLoad(async () => {
    if (!customerId) return null;
    const all = await api<OpenInvoice[]>(
      `/v1/sales/receipts/open-invoices?customerId=${customerId}`,
    );
    // A foreign invoice cannot be received against yet.
    const list = all.filter((i) => !i.currency);
    const target = list.find((i) => i.id === invoiceParam);
    if (target) {
      setValues({ [target.id]: target.open });
      setAmount((a) => a || target.open);
    }
    return { customerId, list, foreign: all.length - list.length };
  }, customerId);
  const invoices = open.data?.customerId === customerId ? open.data.list : null;

  const amountOk = isExactAmount(amount, currency);
  const check = checkAllocations(invoices ?? [], values, currency, amountOk ? amount : '0', date);
  const valid = Boolean(customerId && branchId && accountId && date) && amountOk && check.valid;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (valid) setAsking(true);
  }

  async function save() {
    await run(async () => {
      const r = await api<{ id: string }>('/v1/sales/receipts', {
        method: 'POST',
        body: {
          requestId,
          customerId,
          branchId,
          accountId,
          date,
          amount,
          ...(reference.trim() ? { reference: reference.trim() } : {}),
          ...(memo.trim() ? { memo: memo.trim() } : {}),
          allocations: check.allocations,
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
        <h1>سند قبض جديد</h1>
      </div>
      <Messages error={error ?? customers.error ?? open.error} />
      <section className="t-panel">
        <div className="t-panel-b" style={fieldGrid}>
          <Field
            label="بحث عن عميل"
            maxLength={100}
            onChange={(e) => void customers.search(e.target.value)}
          />
          <SelectField
            label="العميل"
            value={customerId}
            required
            onChange={(e) => {
              setCustomerId(e.target.value);
              setValues({});
            }}
          >
            <option value="">اختر العميل</option>
            {customers.rows.map((c) => (
              <option key={c.id} value={c.id}>
                {customerLabel(c)}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="الفرع"
            value={branchId}
            required
            onChange={(e) => setBranchId(e.target.value)}
          >
            <option value="">اختر الفرع</option>
            {refs.data.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} {b.nameAr}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="الصندوق أو البنك"
            value={accountId}
            required
            onChange={(e) => setAccountId(e.target.value)}
          >
            <option value="">اختر الحساب</option>
            {refs.data.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.nameAr}
              </option>
            ))}
          </SelectField>
          <Field
            label="التاريخ"
            type="date"
            value={date}
            required
            error={check.early ? 'قبل تاريخ إحدى الفواتير الموزع عليها' : null}
            onChange={(e) => setDate(e.target.value)}
          />
          <Field
            label={`المبلغ (${currency})`}
            dir="ltr"
            inputMode="decimal"
            value={amount}
            required
            error={amount && !amountOk ? 'مبلغ غير صحيح' : null}
            onChange={(e) => setAmount(latin(e.target.value))}
          />
          <Field
            label="المرجع"
            maxLength={100}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
          <Field
            label="ملاحظات"
            maxLength={500}
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
          />
        </div>
        {invoices && open.data?.foreign ? <Alert tone="info" title={FOREIGN_HIDDEN} /> : null}
        {!customerId ? null : !invoices ? (
          open.error ? null : (
            <Loading />
          )
        ) : invoices.length === 0 ? (
          <Alert tone="info" title="لا توجد فواتير مفتوحة: يُسجَّل المبلغ دفعة مقدمة." />
        ) : (
          <>
            <AllocationTable open={invoices} values={values} onChange={setValues} />
            <div className="t-panel-b t-row">
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                disabled={!amountOk}
                onClick={() => setValues(spread(invoices, amount))}
              >
                توزيع على الأقدم
              </button>
              <span className={`t-push t-num ${check.valid ? '' : 't-error'}`}>
                الموزع {money(check.sum)}
                {amountOk ? ` · غير الموزع ${money(sub(amount, check.sum))}` : ''}
              </span>
            </div>
          </>
        )}
        <div className="t-panel-f">
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            حفظ وترحيل
          </button>
          <Link href="/sales/receipts" className="t-btn t-btn-ghost">
            إلغاء
          </Link>
        </div>
      </section>
      {asking ? (
        <ConfirmDialog
          title="ترحيل سند القبض"
          confirm="تأكيد القبض"
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => void save()}
        >
          سيُسجَّل قبض {money(amount)} {currency} ويُرحَّل قيده مباشرة.
        </ConfirmDialog>
      ) : null}
    </form>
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
