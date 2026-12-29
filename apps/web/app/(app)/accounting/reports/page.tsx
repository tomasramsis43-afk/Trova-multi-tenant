'use client';

import { currencyDecimals } from '@trova/money';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { urlId } from '../../../../lib/commands';
import { tableRows, toCsv } from '../../../../lib/export';
import { messageFor } from '../../../../lib/errors';
import { formatAmount, formatDate } from '../../../../lib/format';
import { ACCOUNT_TYPE } from '../../../../lib/labels';
import { today } from '../../../../lib/ledger';
import { useSession } from '../../../../lib/session';
import { suits } from '../../../../lib/sector-screens';
import type {
  Account,
  BalanceSheet,
  IncomeStatement,
  Ledger,
  Section,
  TrialBalance,
  VatReturn,
  VatSide,
} from '../../../../lib/types';
import { tr, nameOf } from '../../../../lib/i18n';
import { autoText } from '../../../../lib/auto-text';

type Tab =
  | 'trial'
  | 'ledger'
  | 'income'
  | 'balance'
  | 'vat'
  | 'statement'
  | 'aging'
  | 'sales'
  | 'purchases'
  | 'cash'
  | 'centers';

const TABS: [Tab, string][] = [
  ['trial', 'ميزان المراجعة'],
  ['ledger', 'دفتر الأستاذ'],
  ['income', 'قائمة الدخل'],
  ['balance', 'قائمة المركز المالي'],
  ['vat', 'ضريبة القيمة المضافة'],
  ['statement', 'كشف حساب'],
  ['aging', 'أعمار الديون'],
  ['sales', 'المبيعات والربح'],
  ['purchases', 'المشتريات'],
  ['cash', 'التدفقات النقدية'],
  ['centers', 'مراكز التكلفة'],
];

type PartyKind = 'customer' | 'supplier';

interface CashFlow {
  opening: string;
  change: string;
  closing: string;
  sections: {
    activity: 'operating' | 'investing' | 'financing';
    lines: Section['lines'];
    total: string;
  }[];
}

interface Centers {
  rows: {
    id: string;
    code: string;
    name: string;
    revenue: string;
    expenses: string;
    net: string;
  }[];
  total: { revenue: string; expenses: string; net: string };
}

interface Trade {
  rows: {
    id: string;
    code: string;
    name: string;
    qty: string | null;
    net: string;
    cost: string | null;
    profit: string | null;
  }[];
  total: { net: string; cost: string | null; profit: string | null };
}

interface Party {
  id: string;
  code: string;
  nameAr: string;
}

function SectionRows({ title, section }: { title: string; section: Section }) {
  return (
    <>
      <tr>
        <td
          colSpan={3}
          className="c-wide"
          style={{ fontWeight: 700, background: 'var(--surface-2)' }}
        >
          {title}
        </td>
      </tr>
      {section.lines.map((l) => (
        <tr key={l.accountId}>
          <td className="t-num c-no">{l.code}</td>
          <td>{nameOf(l)}</td>
          <td className="n t-num">{formatAmount(l.amount)}</td>
        </tr>
      ))}
      <tr>
        <td colSpan={2} style={{ fontWeight: 700 }}>
          {tr('إجمالي {title}', { title })}
        </td>
        <td className="n t-num" style={{ fontWeight: 700 }}>
          {formatAmount(section.total)}
        </td>
      </tr>
    </>
  );
}

/** A report's address: ?tab=&from=&to=&party=&partyId=. What is not valid is ignored. */
function Addressed() {
  const params = useSearchParams();
  return <Reports key={params?.toString()} params={new URLSearchParams(params?.toString())} />;
}

export default function ReportsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Addressed />
    </Suspense>
  );
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function Reports({ params }: { params: URLSearchParams }) {
  const { access } = useSession();
  const day = (name: string, otherwise: string) => {
    const v = params.get(name) ?? '';
    return DAY.test(v) && !Number.isNaN(Date.parse(v)) ? v : otherwise;
  };
  const wanted = urlId(params.get('partyId'));
  const year = new Date().getFullYear();
  const [tab, setTab] = useState<Tab>(
    () => TABS.find(([id]) => id === params.get('tab'))?.[0] ?? 'trial',
  );
  const [from, setFrom] = useState(() => day('from', `${year}-01-01`));
  const [to, setTo] = useState(() => day('to', today()));
  const [accountId, setAccountId] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  // Each result is kept with the tab that asked, so one report is never drawn as another.
  const [result, setResult] = useState<{ tab: Tab; body: unknown } | null>(null);
  const data = result?.tab === tab ? result.body : null;
  const latest = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [kind, setKind] = useState<PartyKind>(
    params.get('party') === 'supplier' ? 'supplier' : 'customer',
  );
  const [parties, setParties] = useState<Party[]>([]);
  const [partyId, setPartyId] = useState('');
  const [noParties, setNoParties] = useState(false);
  // Empty is the company's currency and everything in it.
  const [currency, setCurrency] = useState('');
  const [currencies, setCurrencies] = useState<string[]>([]);
  const [by, setBy] = useState<'item' | 'party' | 'category' | 'branch' | 'salesperson'>('item');

  useEffect(() => {
    if (tab !== 'statement') return;
    let stop = false;
    api<Party[]>(`/v1/accounting/reports/parties?party=${kind}`)
      .then((rows) => {
        if (stop) return;
        setParties(rows);
        setCurrency('');
        setPartyId((rows.find((r) => r.id === wanted) ?? rows[0])?.id ?? '');
        setNoParties(rows.length === 0);
      })
      .catch((err) => {
        if (!stop) setError(messageFor(err));
      });
    return () => {
      stop = true;
    };
  }, [tab, kind, access.companyId]);

  useEffect(() => {
    setCurrencies([]);
    if (tab !== 'statement' || !partyId) return;
    let stop = false;
    api<string[]>(`/v1/accounting/reports/statement-currencies?party=${kind}&partyId=${partyId}`)
      .then((list) => {
        if (!stop) setCurrencies(list);
      })
      // Without the list (an older server) the statement is still the company's own.
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [tab, kind, partyId, access.companyId]);

  useEffect(() => {
    api<Account[]>('/v1/accounting/accounts')
      .then((a) => {
        const postable = a.filter((x) => x.isPostable);
        setAccounts(postable);
        setAccountId((cur) => cur || postable[0]?.id || '');
      })
      .catch(() => undefined);
  }, [access.companyId]);

  const run = useCallback(async () => {
    const path =
      tab === 'cash' || tab === 'centers'
        ? `/v1/accounting/reports/${tab === 'cash' ? 'cash-flow' : 'cost-centers'}?from=${from}&to=${to}`
        : tab === 'sales' || tab === 'purchases'
          ? `/v1/accounting/reports/trade?side=${tab}&by=${tab === 'sales' || by === 'party' ? by : 'item'}&from=${from}&to=${to}`
          : tab === 'aging'
            ? `/v1/accounting/reports/aging?party=${kind}&asOf=${to}`
            : tab === 'statement'
              ? partyId
                ? `/v1/accounting/reports/statement?party=${kind}&partyId=${partyId}&from=${from}&to=${to}${currency ? `&currency=${currency}` : ''}`
                : null
              : tab === 'trial'
                ? `/v1/accounting/reports/trial-balance?from=${from}&to=${to}`
                : tab === 'ledger'
                  ? accountId
                    ? `/v1/accounting/reports/ledger?accountId=${accountId}&from=${from}&to=${to}`
                    : null
                  : tab === 'vat'
                    ? `/v1/accounting/reports/vat?from=${from}&to=${to}`
                    : tab === 'income'
                      ? `/v1/accounting/reports/income-statement?from=${from}&to=${to}`
                      : `/v1/accounting/reports/balance-sheet?asOf=${to}`;
    // A slow answer to an earlier choice must not land under the current one.
    const turn = ++latest.current;
    if (!path) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setResult(null);
    try {
      const body = await api(path);
      if (turn !== latest.current) return;
      setResult({ tab, body });
      setError(null);
    } catch (err) {
      if (turn === latest.current) setError(messageFor(err));
    } finally {
      if (turn === latest.current) setLoading(false);
    }
  }, [tab, from, to, accountId, kind, partyId, by, currency]);

  useEffect(() => {
    void run();
  }, [run, access.companyId]);

  const panel = useRef<HTMLElement>(null);
  /** What is on screen is what downloads: the same rows, in the same order. */
  function download() {
    const table = panel.current?.querySelector('table');
    if (!table) {
      setError(tr('لا توجد بيانات للتنزيل'));
      return;
    }
    setError(null);
    // Whose report and which period, so two downloads are not mistaken for each other.
    const who =
      tab === 'ledger'
        ? accounts.find((a) => a.id === accountId)?.code
        : tab === 'statement'
          ? parties.find((x) => x.id === partyId)?.code
          : tab === 'aging'
            ? kind
            : tab === 'sales' || tab === 'purchases'
              ? by
              : undefined;
    const inCurrency = tab === 'statement' && currency ? currency : undefined;
    const since = tab === 'balance' || tab === 'aging' ? undefined : from;
    const [head = [], ...rows] = tableRows(table);
    const url = URL.createObjectURL(
      new Blob([toCsv(head, rows)], { type: 'text/csv;charset=utf-8' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `${['trova', tab, who, inCurrency, since, to].filter(Boolean).join('-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <div className="t-ph">
        <h1>{tr('التقارير المالية')}</h1>
        <div className="t-row t-push">
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={download}
            disabled={loading || !data}
          >
            {tr('تنزيل Excel (CSV)')}
          </button>
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            {tr('طباعة', undefined, 'action')}
          </button>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel" ref={panel}>
        <div className="t-panel-h">
          <div className="t-seg" role="group" aria-label={tr('التقرير')}>
            {TABS.map(([id, text]) => (
              <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
                {tr(text)}
              </button>
            ))}
          </div>
          <div className="t-row t-push">
            {tab === 'ledger' ? (
              <select
                className="t-select"
                aria-label={tr('الحساب')}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                style={{ maxWidth: 260 }}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {nameOf(a)}
                  </option>
                ))}
              </select>
            ) : null}
            {tab === 'sales' || tab === 'purchases' ? (
              <select
                className="t-select"
                aria-label={tr('التجميع')}
                value={by}
                onChange={(e) => {
                  setResult(null);
                  setBy(e.target.value as typeof by);
                }}
              >
                <option value="item">{tr('حسب الصنف')}</option>
                <option value="party">
                  {tab === 'sales' ? tr('حسب العميل') : tr('حسب المورد')}
                </option>
                {tab === 'sales' ? (
                  <>
                    <option value="category">{tr('حسب التصنيف')}</option>
                    <option value="branch">{tr('حسب الفرع')}</option>
                    {suits('sales-commissions', access) ? (
                      <option value="salesperson">{tr('حسب المندوب')}</option>
                    ) : null}
                  </>
                ) : null}
              </select>
            ) : null}
            {tab === 'statement' || tab === 'aging' ? (
              <select
                className="t-select"
                aria-label={tr('النوع')}
                value={kind}
                onChange={(e) => {
                  setPartyId('');
                  setParties([]);
                  setNoParties(false);
                  setCurrency('');
                  setResult(null);
                  setKind(e.target.value as PartyKind);
                }}
              >
                <option value="customer">{tr('العملاء')}</option>
                <option value="supplier">{tr('الموردون')}</option>
              </select>
            ) : null}
            {tab === 'statement' ? (
              <select
                className="t-select"
                aria-label={tr('الطرف')}
                value={partyId}
                onChange={(e) => {
                  setCurrency('');
                  setPartyId(e.target.value);
                }}
                style={{ maxWidth: 260 }}
              >
                {parties.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.code} {nameOf(x)}
                  </option>
                ))}
              </select>
            ) : null}
            {tab === 'statement' && currencies.length > 0 ? (
              <select
                className="t-select"
                aria-label={tr('العملة')}
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                <option value="">{tr('عملة الشركة (الكل)')}</option>
                {currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            ) : null}
            {tab !== 'balance' && tab !== 'aging' ? (
              <input
                type="date"
                className="t-input"
                aria-label={tr('من تاريخ')}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            ) : null}
            <input
              type="date"
              className="t-input"
              aria-label={tab === 'balance' || tab === 'aging' ? tr('حتى تاريخ') : tr('إلى تاريخ')}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
        {tab === 'statement' && noParties ? (
          <Empty title={tr('لا يوجد من يُعرض كشفه بعد')} icon="info" />
        ) : loading || (!data && !error) ? (
          <Loading />
        ) : null}
        {!loading && tab === 'trial' && data ? <Trial data={data as TrialBalance} /> : null}
        {!loading && tab === 'ledger' && data ? <LedgerView data={data as Ledger} /> : null}
        {!loading && tab === 'income' && data ? <Income data={data as IncomeStatement} /> : null}
        {!loading && tab === 'balance' && data ? <Balance data={data as BalanceSheet} /> : null}
        {!loading && tab === 'vat' && data ? <VatView data={data as VatReturn} /> : null}
        {!loading && tab === 'statement' && data ? (
          <StatementView data={data as Statement} />
        ) : null}
        {!loading && tab === 'aging' && data ? <AgingView data={data as Aging} /> : null}
        {!loading && tab === 'cash' && data ? <CashView data={data as CashFlow} /> : null}
        {!loading && tab === 'centers' && data ? <CentersView data={data as Centers} /> : null}
        {!loading && (tab === 'sales' || tab === 'purchases') && data ? (
          <TradeView data={data as Trade} sales={tab === 'sales'} />
        ) : null}
      </section>
    </>
  );
}

function Trial({ data }: { data: TrialBalance }) {
  if (data.rows.length === 0) return <Empty title={tr('لا توجد حركة في هذه الفترة')} icon="info" />;
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('الرمز')}</th>
            <th>{tr('الحساب')}</th>
            <th>{tr('النوع')}</th>
            <th className="n">{tr('رصيد أول')}</th>
            <th className="n">{tr('مدين')}</th>
            <th className="n">{tr('دائن')}</th>
            <th className="n">{tr('رصيد آخر')}</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.accountId}>
              <td className="t-num c-no">{r.code}</td>
              <td className="c-wide">
                <b>{nameOf(r)}</b>
              </td>
              <td className="c-no">{tr(ACCOUNT_TYPE[r.type])}</td>
              <td className="n t-num" data-label={tr('رصيد أول')}>
                {formatAmount(r.opening)}
              </td>
              <td className="n t-num" data-label={tr('مدين')}>
                {formatAmount(r.debit)}
              </td>
              <td className="n t-num" data-label={tr('دائن')}>
                {formatAmount(r.credit)}
              </td>
              <td className="n t-num" data-label={tr('رصيد آخر')}>
                {formatAmount(r.closing)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4} className="c-wide">
              {tr('الإجمالي')}
            </td>
            <td className="n t-num" data-label={tr('مدين')}>
              {formatAmount(data.totals.debit)}
            </td>
            <td className="n t-num" data-label={tr('دائن')}>
              {formatAmount(data.totals.credit)}
            </td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function LedgerView({ data }: { data: Ledger }) {
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('التاريخ')}</th>
            <th>{tr('القيد')}</th>
            <th>{tr('البيان')}</th>
            <th className="n">{tr('مدين')}</th>
            <th className="n">{tr('دائن')}</th>
            <th className="n">{tr('الرصيد')}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td colSpan={5}>{tr('رصيد أول المدة')}</td>
            <td className="n t-num">{formatAmount(data.opening)}</td>
          </tr>
          {data.lines.map((l, i) => (
            <tr key={`${l.entryId}-${i}`}>
              <td className="t-num">{formatDate(l.date)}</td>
              <td className="t-num">{l.number}</td>
              <td className="c-wide">{autoText(l.description ?? l.memo)}</td>
              <td className="n t-num" data-label={tr('مدين')}>
                {formatAmount(l.debit)}
              </td>
              <td className="n t-num" data-label={tr('دائن')}>
                {formatAmount(l.credit)}
              </td>
              <td className="n t-num" data-label={tr('الرصيد')}>
                {formatAmount(l.balance)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={5}>{tr('رصيد آخر المدة')}</td>
            <td className="n t-num">{formatAmount(data.closing)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function Income({ data }: { data: IncomeStatement }) {
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <tbody>
          <SectionRows title={tr('الإيرادات')} section={data.revenue} />
          <SectionRows title={tr('المصروفات')} section={data.expenses} />
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>{tr('صافي الدخل')}</td>
            <td className="n t-num">{formatAmount(data.netIncome)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function Balance({ data }: { data: BalanceSheet }) {
  return (
    <>
      {!data.balanced ? (
        <Alert tone="bad" title={tr('الميزانية غير متوازنة. راجع القيود قبل الاعتماد.')} />
      ) : null}
      <div className="t-tablewrap">
        <table className="t-table t-cardlist">
          <tbody>
            <SectionRows title={tr('الأصول')} section={data.assets} />
            <SectionRows title={tr('الالتزامات')} section={data.liabilities} />
            <SectionRows title={tr('حقوق الملكية')} section={data.equity} />
            <tr>
              <td colSpan={2}>{tr('نتيجة السنة غير المقفلة')}</td>
              <td className="n t-num">{formatAmount(data.equity.unclosedResult)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>{tr('إجمالي الالتزامات وحقوق الملكية')}</td>
              <td className="n t-num">{formatAmount(data.totalLiabilitiesAndEquity)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </>
  );
}

const CATEGORY: Record<string, string> = {
  S: 'خاضعة',
  Z: 'صفرية',
  E: 'معفاة',
  O: 'خارج نطاق الضريبة',
};

function VatRows({ title, side }: { title: string; side: VatSide }) {
  return (
    <>
      <tr>
        <td
          colSpan={4}
          className="c-wide"
          style={{ fontWeight: 700, background: 'var(--surface-2)' }}
        >
          {title}
        </td>
      </tr>
      {side.rows.map((r) => (
        <tr key={`${r.category}-${r.rate}`}>
          <td>{tr(CATEGORY[r.category] ?? r.category)}</td>
          <td className="n t-num" data-label={tr('النسبة')}>
            {tr('{rate}٪', { rate: r.rate })}
          </td>
          <td className="n t-num" data-label={tr('المبلغ قبل الضريبة')}>
            {formatAmount(r.net)}
          </td>
          <td className="n t-num" data-label={tr('الضريبة')}>
            {formatAmount(r.tax)}
          </td>
        </tr>
      ))}
      <tr>
        <td colSpan={2} className="c-wide">
          {tr('إجمالي المستندات')}
        </td>
        <td className="n t-num" data-label={tr('المبلغ قبل الضريبة')}>
          {formatAmount(side.net)}
        </td>
        <td className="n t-num" data-label={tr('الضريبة')}>
          {formatAmount(side.tax)}
        </td>
      </tr>
      {Number(side.assets.tax) !== 0 ? (
        <tr>
          <td colSpan={2} className="c-wide">
            {tr('أصول ثابتة')}
          </td>
          <td className="n t-num" data-label={tr('المبلغ قبل الضريبة')}>
            {formatAmount(side.assets.net)}
          </td>
          <td className="n t-num" data-label={tr('الضريبة')}>
            {formatAmount(side.assets.tax)}
          </td>
        </tr>
      ) : null}
      {Number(side.other) !== 0 ? (
        <tr>
          <td colSpan={3} className="t-muted c-wide">
            {tr(
              'حركات أخرى على حساب الضريبة (قيود يدوية وسداد وأرصدة افتتاحية)، لا تدخل في المستحق',
            )}
          </td>
          <td className="n t-num t-muted">{formatAmount(side.other)}</td>
        </tr>
      ) : null}
    </>
  );
}

function VatView({ data }: { data: VatReturn }) {
  return (
    <>
      <div className="t-tablewrap">
        <table className="t-table t-cardlist">
          <thead>
            <tr>
              <th>{tr('الفئة')}</th>
              <th className="n">{tr('النسبة')}</th>
              <th className="n">{tr('المبلغ قبل الضريبة')}</th>
              <th className="n">{tr('الضريبة')}</th>
            </tr>
          </thead>
          <tbody>
            <VatRows title={tr('المبيعات (ضريبة المخرجات)')} side={data.sales} />
            <VatRows title={tr('المشتريات (ضريبة المدخلات)')} side={data.purchases} />
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>
                {Number(data.due) < 0 ? tr('رصيد ضريبي لصالحك') : tr('صافي الضريبة المستحقة')}
              </td>
              {/* The label already says which way it goes. */}
              <td className="n t-num">{formatAmount(String(data.due).replace(/^-/, ''))}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="t-muted">
        {tr('أرقام مساعدة لتعبئة الإقرار من مستندات النظام. راجعها قبل تقديم الإقرار.')}
      </p>
    </>
  );
}

interface Statement {
  /** Only when one foreign currency was asked for. */
  currency?: string;
  opening: string;
  closing: string;
  lines: {
    date: string;
    number: string;
    description: string | null;
    charge: string;
    payment: string;
    balance: string;
  }[];
}

function StatementView({ data }: { data: Statement }) {
  // Named in the headings, so print and the download say which money this is.
  const unit = data.currency ? ` (${data.currency})` : '';
  const decimals = data.currency ? currencyDecimals(data.currency) : undefined;
  const amount = (v: string) => formatAmount(v, decimals);
  return (
    <>
      <div className="t-tablewrap">
        <table className="t-table t-cardlist">
          <thead>
            <tr>
              <th>{tr('التاريخ')}</th>
              <th>{tr('القيد')}</th>
              <th>{tr('البيان')}</th>
              <th className="n">
                {tr('مستحق')}
                {unit}
              </th>
              <th className="n">
                {tr('مسدد')}
                {unit}
              </th>
              <th className="n">
                {tr('الرصيد')}
                {unit}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={5}>{tr('رصيد أول المدة')}</td>
              <td className="n t-num">{amount(data.opening)}</td>
            </tr>
            {data.lines.map((l, i) => (
              <tr key={`${l.number}-${i}`}>
                <td className="t-num">{formatDate(l.date)}</td>
                <td className="t-num">{l.number}</td>
                <td className="c-wide">{autoText(l.description)}</td>
                <td className="n t-num" data-label={tr('مستحق') + unit}>
                  {amount(l.charge)}
                </td>
                <td className="n t-num" data-label={tr('مسدد') + unit}>
                  {amount(l.payment)}
                </td>
                <td className="n t-num" data-label={tr('الرصيد') + unit}>
                  {amount(l.balance)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={5}>{tr('رصيد آخر المدة')}</td>
              <td className="n t-num">{amount(data.closing)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {data.currency ? (
        <p className="t-muted">
          {tr('مستندات {currency} فقط وبمبالغها. ما كان بعملة الشركة وفروق الصرف لا يظهر هنا.', {
            currency: data.currency,
          })}
        </p>
      ) : null}
    </>
  );
}

interface Aging {
  rows: { partyId: string; code: string; name: string; balance: string; buckets: string[] }[];
  totals: string[];
  total: string;
}

function AgingView({ data }: { data: Aging }) {
  if (data.rows.length === 0) return <Empty title={tr('لا توجد أرصدة')} icon="info" />;
  const buckets = [tr('0–30 يومًا'), '31–60', '61–90', tr('أكثر من 90')];
  return (
    <>
      <div className="t-tablewrap">
        <table className="t-table t-cardlist">
          <thead>
            <tr>
              <th>{tr('الرمز')}</th>
              <th>{tr('الاسم')}</th>
              <th className="n">{tr('0–30 يومًا')}</th>
              <th className="n">31–60</th>
              <th className="n">61–90</th>
              <th className="n">{tr('أكثر من 90')}</th>
              <th className="n">{tr('الرصيد')}</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.partyId}>
                <td className="t-num c-no">{r.code}</td>
                <td className="c-wide">
                  <b>{r.name}</b>
                </td>
                {r.buckets.map((b, i) => (
                  <td key={i} className="n t-num" data-label={buckets[i]}>
                    {formatAmount(b)}
                  </td>
                ))}
                <td className="n t-num" data-label={tr('الرصيد')}>
                  {formatAmount(r.balance)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2} className="c-wide">
                {tr('الإجمالي')}
              </td>
              {data.totals.map((b, i) => (
                <td key={i} className="n t-num" data-label={buckets[i]}>
                  {formatAmount(b)}
                </td>
              ))}
              <td className="n t-num" data-label={tr('الرصيد')}>
                {formatAmount(data.total)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="t-muted">
        {tr(
          'التسديدات تُطبَّق على الأقدم أولًا، والعمر محسوب من تاريخ المستند. الرصيد السالب دفعة مقدمة.',
        )}
      </p>
    </>
  );
}

function TradeView({ data, sales }: { data: Trade; sales: boolean }) {
  if (data.rows.length === 0) return <Empty title={tr('لا توجد حركة في هذه الفترة')} icon="info" />;
  const byItem = data.rows.some((r) => r.qty !== null);
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('الرمز')}</th>
            <th>{tr('الاسم')}</th>
            {byItem ? <th className="n">{tr('الكمية')}</th> : null}
            <th className="n">{tr('الصافي قبل الضريبة')}</th>
            {sales ? <th className="n">{tr('التكلفة')}</th> : null}
            {sales ? <th className="n">{tr('الربح')}</th> : null}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.id}>
              <td className="t-num c-no">{r.code}</td>
              <td className="c-wide">
                <b>{r.name}</b>
              </td>
              {byItem ? (
                <td className="n t-num" data-label={tr('الكمية')}>
                  {r.qty}
                </td>
              ) : null}
              <td className="n t-num" data-label={tr('الصافي قبل الضريبة')}>
                {formatAmount(r.net)}
              </td>
              {sales ? (
                <td className="n t-num" data-label={tr('التكلفة')}>
                  {formatAmount(r.cost ?? '0')}
                </td>
              ) : null}
              {sales ? (
                <td className="n t-num" data-label={tr('الربح')}>
                  {formatAmount(r.profit ?? '0')}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={byItem ? 3 : 2} className="c-wide">
              {tr('الإجمالي')}
            </td>
            <td className="n t-num" data-label={tr('الصافي قبل الضريبة')}>
              {formatAmount(data.total.net)}
            </td>
            {sales ? (
              <td className="n t-num" data-label={tr('التكلفة')}>
                {formatAmount(data.total.cost ?? '0')}
              </td>
            ) : null}
            {sales ? (
              <td className="n t-num" data-label={tr('الربح')}>
                {formatAmount(data.total.profit ?? '0')}
              </td>
            ) : null}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

const ACTIVITY = {
  operating: 'من التشغيل',
  investing: 'من الاستثمار (الأصول الثابتة)',
  financing: 'من التمويل (رأس المال والقروض)',
};

function CashView({ data }: { data: CashFlow }) {
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <tbody>
          <tr>
            <td colSpan={2} style={{ fontWeight: 700 }}>
              {tr('النقدية أول الفترة')}
            </td>
            <td className="n t-num">{formatAmount(data.opening)}</td>
          </tr>
          {data.sections.map((s) => (
            <SectionRows
              key={s.activity}
              title={tr('التدفقات {activity}', { activity: tr(ACTIVITY[s.activity]) })}
              section={{ lines: s.lines, total: s.total }}
            />
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>{tr('صافي التغير')}</td>
            <td className="n t-num">{formatAmount(data.change)}</td>
          </tr>
          <tr>
            <td colSpan={2}>{tr('النقدية آخر الفترة')}</td>
            <td className="n t-num">{formatAmount(data.closing)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function CentersView({ data }: { data: Centers }) {
  if (data.rows.length === 0) return <Empty title={tr('لا توجد حركة في هذه الفترة')} icon="info" />;
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('الرمز')}</th>
            <th>{tr('مركز التكلفة')}</th>
            <th className="n">{tr('الإيرادات')}</th>
            <th className="n">{tr('المصروفات')}</th>
            <th className="n">{tr('الصافي')}</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.id}>
              <td className="t-num c-no">{r.code}</td>
              <td className="c-wide">
                <b>{r.name}</b>
              </td>
              <td className="n t-num" data-label={tr('الإيرادات')}>
                {formatAmount(r.revenue)}
              </td>
              <td className="n t-num" data-label={tr('المصروفات')}>
                {formatAmount(r.expenses)}
              </td>
              <td className="n t-num" data-label={tr('الصافي')}>
                {formatAmount(r.net)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2} className="c-wide">
              {tr('الإجمالي')}
            </td>
            <td className="n t-num" data-label={tr('الإيرادات')}>
              {formatAmount(data.total.revenue)}
            </td>
            <td className="n t-num" data-label={tr('المصروفات')}>
              {formatAmount(data.total.expenses)}
            </td>
            <td className="n t-num" data-label={tr('الصافي')}>
              {formatAmount(data.total.net)}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
