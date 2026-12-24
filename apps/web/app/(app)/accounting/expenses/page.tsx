'use client';

import { Attachments } from '../../../../components/attachments/attachments';
import { add, compare, div, mul, roundToCurrency } from '@trova/money';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type FormEvent } from 'react';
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
import { ProjectSelect } from '../../../../components/projects/project-select';
import type { ProjectRef } from '../../../../components/projects/data';
import { latin } from '../../../../components/sales/common';
import { MoreRows, useMore } from '../../../../components/paged';
import { Dialog, Alert, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { urlId } from '../../../../lib/commands';
import { journeyOf } from '../../../../lib/journey';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { Account } from '../../../../lib/types';
import { tr, nameOf } from '../../../../lib/i18n';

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
  /** Missing on a server that does not keep it yet. */
  project?: ProjectRef | null;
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

/** The cash box first, then other money accounts, then the rest. */
const isMoney = (a: Account) => a.code.startsWith('1101') || a.code.startsWith('1102');

function NewVoucher({
  options,
  project,
  onSaved,
}: {
  options: Options;
  /** From «مصروف على المشروع». */
  project: string;
  onSaved: (text: string) => void;
}) {
  const { access } = useSession();
  const easy = journeyOf(access.company.sector) !== null;
  const currency = access.company.baseCurrency;
  // One id per voucher, so a second press cannot pay twice.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(today());
  const [branchId, setBranchId] = useState('');
  const [payee, setPayee] = useState('');
  const assets = options.accounts.filter((a) => a.type === 'asset');
  const expenses = options.accounts.filter((a) => a.type === 'expense');
  const money1101 = assets.find((a) => a.code === '1101') ?? assets.find(isMoney);
  // What is spent on a project is its cost, unless the user says otherwise.
  const [expenseAccountId, setExpense] = useState(() => {
    if (!easy) return '';
    if (expenses.length === 1) return expenses[0]!.id;
    return (project && expenses.find((a) => a.code === '5101')?.id) || '';
  });
  const [cashAccountId, setCash] = useState(() => money1101?.id ?? '');
  const [projectId, setProject] = useState(project);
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
          ...(projectId ? { projectId } : {}),
          ...(memo.trim() ? { memo: memo.trim() } : {}),
        },
      });
      setRequestId(crypto.randomUUID());
      setPayee('');
      setTotal('');
      setMemo('');
      onSaved(
        r.number
          ? tr('صدر السند {number}.', { number: String(r.number) })
          : tr('أُرسل السند للموافقة.'),
      );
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
            label={tr('التاريخ')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <SelectField
            label={tr('الفرع')}
            value={branch}
            onChange={(e) => setBranchId(e.target.value)}
          >
            <option value="">{tr('اختر الفرع')}</option>
            {options.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {nameOf(b)}
              </option>
            ))}
          </SelectField>
          <Field label={tr('المستفيد')} value={payee} onChange={(e) => setPayee(e.target.value)} />
          <ProjectSelect value={projectId} onChange={setProject} />
          <SelectField
            label={tr('حساب المصروف')}
            value={expenseAccountId}
            onChange={(e) => setExpense(e.target.value)}
          >
            <AccountOptions accounts={options.accounts} types={['expense']} />
          </SelectField>
          <SelectField
            label={tr('دُفع من')}
            value={cashAccountId}
            onChange={(e) => setCash(e.target.value)}
          >
            {easy ? (
              <>
                <AccountOptions accounts={assets.filter(isMoney)} types={['asset']} />
                <optgroup label={tr('حسابات أخرى')}>
                  {assets
                    .filter((a) => !isMoney(a))
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} {nameOf(a)}
                      </option>
                    ))}
                </optgroup>
              </>
            ) : (
              <AccountOptions accounts={options.accounts} types={['asset']} />
            )}
          </SelectField>
          <Field
            label={tr('المبلغ المدفوع (شامل الضريبة)')}
            inputMode="decimal"
            value={total}
            onChange={(e) => setTotal(latin(e.target.value))}
            error={total && !amountOk ? tr('اكتب مبلغًا صحيحًا.') : null}
            hint={tax ? tr('منها ضريبة {amount}', { amount: money(tax, currency) }) : undefined}
          />
          <SelectField
            label={tr('الضريبة')}
            value={taxCodeId}
            onChange={(e) => setTax(e.target.value)}
          >
            <option value="">{tr('بدون ضريبة')}</option>
            {options.taxCodes.map((t) => (
              <option key={t.id} value={t.id}>
                {nameOf(t)}
              </option>
            ))}
          </SelectField>
          <Field label={tr('البيان')} value={memo} onChange={(e) => setMemo(e.target.value)} />
        </div>
      </div>
      <div className="t-panel-f t-row">
        <button
          type="submit"
          className="t-btn t-btn-primary"
          disabled={busy || !valid || !amountOk}
        >
          {tr('صرف')}
        </button>
      </div>
    </form>
  );
}

function Expenses() {
  const { access } = useSession();
  const asked = urlId(useSearchParams().get('project'));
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
  const [files, setFiles] = useState<Voucher | null>(null);
  useEffect(() => {
    if (!printing) return;
    window.print();
  }, [printing]);
  const rows = older.rows;
  const byProject = rows?.some((v) => v.project) ?? false;

  return (
    <>
      <div className="t-ph">
        <h1>{tr('سندات المصروفات')}</h1>
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {options.error ? <Alert tone="bad" title={options.error} /> : null}
      {options.data ? (
        <NewVoucher
          options={options.data}
          project={asked}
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
        <Empty title={tr('لا توجد سندات مصروفات بعد')} />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('الرقم')}</th>
                <th>{tr('التاريخ')}</th>
                <th>{tr('المستفيد')}</th>
                {byProject ? <th>{tr('المشروع')}</th> : null}
                <th className="n">{tr('المبلغ')}</th>
                <th className="n">{tr('الضريبة')}</th>
                <th>{tr('الحالة')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.id}>
                  <td data-label={tr('الرقم')} className="t-num">
                    <Link href={`/accounting/journal/${v.entryId}`}>{v.number ?? tr('مسودة')}</Link>
                  </td>
                  <td data-label={tr('التاريخ')} className="t-num">
                    {formatDate(v.date)}
                  </td>
                  <td data-label={tr('المستفيد')}>{v.payee}</td>
                  {byProject ? (
                    <td data-label={tr('المشروع')}>
                      {v.project ? (
                        <Link href={`/projects/${v.project.id}`}>{v.project.name}</Link>
                      ) : null}
                    </td>
                  ) : null}
                  <td data-label={tr('المبلغ')} className="n t-num">
                    {money(v.total, currency)}
                  </td>
                  <td data-label={tr('الضريبة')} className="n t-num">
                    {compare(v.tax, '0') > 0 ? money(v.tax, currency) : ''}
                  </td>
                  <td data-label={tr('الحالة')}>{tr(STATUS[v.status])}</td>
                  <td className="c-wide">
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      onClick={() => setPrinting({ ...v })}
                    >
                      {tr('طباعة', undefined, 'action')}
                    </button>
                    <button type="button" className="t-btn t-btn-ghost" onClick={() => setFiles(v)}>
                      {tr('المرفقات')}
                    </button>
                    {mayPay && can(access, 'accounting.journal.create') ? (
                      <Link
                        className="t-btn t-btn-ghost"
                        href={`/accounting/recurring?kind=expense&from=${v.entryId}`}
                      >
                        {tr('اجعله متكررًا')}
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <MoreRows list={older} />
      {files ? (
        <Dialog
          title={tr('مرفقات السند {number}', { number: files.number ?? '' })}
          onClose={() => setFiles(null)}
          footer={
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setFiles(null)}>
              {tr('إغلاق')}
            </button>
          }
        >
          <Attachments kind="expenses" id={files.entryId} canWrite={mayPay} />
        </Dialog>
      ) : null}
      {printing ? (
        <VoucherPaper
          number={printing.number}
          warning={
            printing.status === 'posted'
              ? null
              : printing.status === 'reversed'
                ? 'سند معكوس' // i18n-ignore
                : 'سند غير مرحّل' // i18n-ignore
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

export default function ExpensesPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Expenses />
    </Suspense>
  );
}
