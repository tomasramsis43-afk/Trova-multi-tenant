'use client';

import { add, compare, div, mul, roundToCurrency } from '@trova/money';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import {
  AccountOptions,
  errorText,
  exact,
  grid,
  money,
  positive,
  useLoad,
} from '../../../../components/purchases/common';
import { VoucherPaper } from '../../../../components/purchases/paper';
import { latin } from '../../../../components/sales/common';
import { MoreRows, useMore } from '../../../../components/paged';
import { Alert, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { Account } from '../../../../lib/types';

interface Options {
  accounts: Account[];
  taxCodes: { id: string; nameAr: string; rate: string }[];
  branches: { id: string; nameAr: string }[];
}

interface Voucher {
  id: string;
  entryId: string;
  number: string | null;
  date: string;
  status: 'draft' | 'posted' | 'reversed';
  memo: string | null;
  payee: string;
  net: string;
  tax: string;
  total: string;
}

const API = '/v1/accounting/expense-vouchers';
const OWN = {
  ACCOUNT_INVALID: 'اختر حساب مصروف وحساب صندوق أو بنك يقبلان الترحيل.',
  TAX_CODE_NOT_FOUND: 'كود الضريبة غير متاح.',
  REQUEST_ID_REUSED: 'حُفظ سند بهذا الطلب من قبل ببيانات مختلفة. راجع القائمة ثم أعد فتح الصفحة.',
};
const STATUS = { draft: 'لم يُرحّل بعد', posted: 'مرحّل', reversed: 'معكوس' } as const;

function NewVoucher({ options, onSaved }: { options: Options; onSaved: (text: string) => void }) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  // One id per voucher, so a second press cannot pay twice.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(today());
  const [branchId, setBranchId] = useState('');
  const [payee, setPayee] = useState('');
  const [expenseAccountId, setExpense] = useState('');
  const [cashAccountId, setCash] = useState('');
  const [total, setTotal] = useState('');
  const [taxCodeId, setTax] = useState('');
  const [memo, setMemo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const branch = branchId || (options.branches.length === 1 ? options.branches[0]!.id : '');
  const paid = total.trim();
  const amountOk = positive(paid) && exact(paid, currency);
  const rate = options.taxCodes.find((t) => t.id === taxCodeId)?.rate ?? '0';
  const tax =
    amountOk && compare(rate, '0') > 0
      ? roundToCurrency(div(mul(paid, rate), add('100', rate), 10), currency)
      : null;
  const valid = Boolean(date && branch && payee.trim() && expenseAccountId && cashAccountId);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || !amountOk || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ number: string | null }>(API, {
        method: 'POST',
        body: {
          requestId,
          date,
          branchId: branch,
          payee: payee.trim(),
          expenseAccountId,
          cashAccountId,
          total: paid,
          ...(taxCodeId ? { taxCodeId } : {}),
          ...(memo.trim() ? { memo: memo.trim() } : {}),
        },
      });
      setRequestId(crypto.randomUUID());
      setPayee('');
      setTotal('');
      setMemo('');
      onSaved(r.number ? `صدر السند ${r.number}.` : 'أُرسل السند للموافقة.');
    } catch (err) {
      setError(errorText(err, OWN));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="t-panel" onSubmit={save}>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        <div style={grid}>
          <Field
            label="التاريخ"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <SelectField label="الفرع" value={branch} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">اختر الفرع</option>
            {options.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameAr}
              </option>
            ))}
          </SelectField>
          <Field label="المستفيد" value={payee} onChange={(e) => setPayee(e.target.value)} />
          <SelectField
            label="حساب المصروف"
            value={expenseAccountId}
            onChange={(e) => setExpense(e.target.value)}
          >
            <AccountOptions accounts={options.accounts} types={['expense']} />
          </SelectField>
          <SelectField
            label="دُفع من"
            value={cashAccountId}
            onChange={(e) => setCash(e.target.value)}
          >
            <AccountOptions accounts={options.accounts} types={['asset']} />
          </SelectField>
          <Field
            label="المبلغ المدفوع (شامل الضريبة)"
            inputMode="decimal"
            value={total}
            onChange={(e) => setTotal(latin(e.target.value))}
            error={total && !amountOk ? 'اكتب مبلغًا صحيحًا.' : null}
            hint={tax ? `منها ضريبة ${money(tax, currency)}` : undefined}
          />
          <SelectField label="الضريبة" value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
            <option value="">بدون ضريبة</option>
            {options.taxCodes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.nameAr}
              </option>
            ))}
          </SelectField>
          <Field label="البيان" value={memo} onChange={(e) => setMemo(e.target.value)} />
        </div>
      </div>
      <div className="t-panel-f t-row">
        <button
          type="submit"
          className="t-btn t-btn-primary"
          disabled={busy || !valid || !amountOk}
        >
          صرف
        </button>
      </div>
    </form>
  );
}

export default function ExpensesPage() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const mayPay = can(access, 'accounting.journal.post');
  const options = useLoad(
    () => (mayPay ? api<Options>(`${API}/options`) : Promise.resolve(null)),
    String(mayPay),
  );
  const fetchRows = (offset = 0) => api<Voucher[]>(`${API}?limit=100&offset=${offset}`);
  const list = useLoad(() => fetchRows());
  const older = useMore(list.data, fetchRows, 100);
  const [notice, setNotice] = useState<string | null>(null);
  const [printing, setPrinting] = useState<Voucher | null>(null);
  useEffect(() => {
    if (!printing) return;
    window.print();
  }, [printing]);
  const rows = older.rows;

  return (
    <>
      <div className="t-ph">
        <h1>سندات المصروفات</h1>
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {options.error ? <Alert tone="bad" title={options.error} /> : null}
      {options.data ? (
        <NewVoucher
          options={options.data}
          onSaved={(text) => {
            setNotice(text);
            list.reload();
          }}
        />
      ) : null}
      {list.error ? <Alert tone="bad" title={list.error} /> : null}
      {!rows ? (
        list.error ? null : (
          <Loading />
        )
      ) : rows.length === 0 ? (
        <Empty title="لا توجد سندات مصروفات بعد" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>الرقم</th>
                <th>التاريخ</th>
                <th>المستفيد</th>
                <th className="n">المبلغ</th>
                <th className="n">الضريبة</th>
                <th>الحالة</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.id}>
                  <td className="t-num">
                    <Link href={`/accounting/journal/${v.entryId}`}>{v.number ?? 'مسودة'}</Link>
                  </td>
                  <td className="t-num">{formatDate(v.date)}</td>
                  <td>{v.payee}</td>
                  <td className="n t-num">{money(v.total, currency)}</td>
                  <td className="n t-num">
                    {compare(v.tax, '0') > 0 ? money(v.tax, currency) : ''}
                  </td>
                  <td>{STATUS[v.status]}</td>
                  <td>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      onClick={() => setPrinting({ ...v })}
                    >
                      طباعة
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <MoreRows list={older} />
      {printing ? (
        <VoucherPaper
          number={printing.number}
          warning={
            printing.status === 'posted'
              ? null
              : printing.status === 'reversed'
                ? 'سند معكوس'
                : 'سند غير مرحّل'
          }
          supplier={printing.payee}
          date={printing.date}
          amount={printing.total}
          currency={currency}
          reference={null}
          memo={printing.memo}
          unallocated={null}
          settles={[]}
        />
      ) : null}
    </>
  );
}
