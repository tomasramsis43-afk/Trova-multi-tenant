'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatAmount, formatDate } from '../../../../lib/format';
import { ACCOUNT_TYPE } from '../../../../lib/labels';
import { today } from '../../../../lib/ledger';
import { useSession } from '../../../../lib/session';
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

type Tab = 'trial' | 'ledger' | 'income' | 'balance' | 'vat';

const TABS: [Tab, string][] = [
  ['trial', 'ميزان المراجعة'],
  ['ledger', 'دفتر الأستاذ'],
  ['income', 'قائمة الدخل'],
  ['balance', 'الميزانية'],
  ['vat', 'ضريبة القيمة المضافة'],
];

function SectionRows({ title, section }: { title: string; section: Section }) {
  return (
    <>
      <tr>
        <td colSpan={3} style={{ fontWeight: 700, background: 'var(--surface-2)' }}>
          {title}
        </td>
      </tr>
      {section.lines.map((l) => (
        <tr key={l.accountId}>
          <td className="t-num">{l.code}</td>
          <td>{l.nameAr}</td>
          <td className="n t-num">{formatAmount(l.amount)}</td>
        </tr>
      ))}
      <tr>
        <td colSpan={2} style={{ fontWeight: 700 }}>
          إجمالي {title}
        </td>
        <td className="n t-num" style={{ fontWeight: 700 }}>
          {formatAmount(section.total)}
        </td>
      </tr>
    </>
  );
}

export default function ReportsPage() {
  const { access } = useSession();
  const year = new Date().getFullYear();
  const [tab, setTab] = useState<Tab>('trial');
  const [from, setFrom] = useState(`${year}-01-01`);
  const [to, setTo] = useState(today());
  const [accountId, setAccountId] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [data, setData] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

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
      tab === 'trial'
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
    if (!path) return;
    setLoading(true);
    setData(null);
    try {
      setData(await api(path));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, [tab, from, to, accountId]);

  useEffect(() => {
    void run();
  }, [run, access.companyId]);

  return (
    <>
      <div className="t-ph">
        <h1>التقارير المالية</h1>
        <div className="t-row t-push">
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            طباعة
          </button>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <div className="t-seg" role="group" aria-label="التقرير">
            {TABS.map(([id, text]) => (
              <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
                {text}
              </button>
            ))}
          </div>
          <div className="t-row t-push">
            {tab === 'ledger' ? (
              <select
                className="t-select"
                aria-label="الحساب"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                style={{ maxWidth: 260 }}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.nameAr}
                  </option>
                ))}
              </select>
            ) : null}
            {tab !== 'balance' ? (
              <input
                type="date"
                className="t-input"
                aria-label="من تاريخ"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            ) : null}
            <input
              type="date"
              className="t-input"
              aria-label={tab === 'balance' ? 'حتى تاريخ' : 'إلى تاريخ'}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
        {loading || !data ? <Loading /> : null}
        {!loading && tab === 'trial' && data ? <Trial data={data as TrialBalance} /> : null}
        {!loading && tab === 'ledger' && data ? <LedgerView data={data as Ledger} /> : null}
        {!loading && tab === 'income' && data ? <Income data={data as IncomeStatement} /> : null}
        {!loading && tab === 'balance' && data ? <Balance data={data as BalanceSheet} /> : null}
        {!loading && tab === 'vat' && data ? <VatView data={data as VatReturn} /> : null}
      </section>
    </>
  );
}

function Trial({ data }: { data: TrialBalance }) {
  if (data.rows.length === 0) return <Empty title="لا توجد حركة في هذه الفترة" icon="info" />;
  return (
    <div className="t-tablewrap">
      <table className="t-table">
        <thead>
          <tr>
            <th>الرمز</th>
            <th>الحساب</th>
            <th>النوع</th>
            <th className="n">رصيد أول</th>
            <th className="n">مدين</th>
            <th className="n">دائن</th>
            <th className="n">رصيد آخر</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.accountId}>
              <td className="t-num">{r.code}</td>
              <td>{r.nameAr}</td>
              <td>{ACCOUNT_TYPE[r.type]}</td>
              <td className="n t-num">{formatAmount(r.opening)}</td>
              <td className="n t-num">{formatAmount(r.debit)}</td>
              <td className="n t-num">{formatAmount(r.credit)}</td>
              <td className="n t-num">{formatAmount(r.closing)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4}>الإجمالي</td>
            <td className="n t-num">{formatAmount(data.totals.debit)}</td>
            <td className="n t-num">{formatAmount(data.totals.credit)}</td>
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
      <table className="t-table">
        <thead>
          <tr>
            <th>التاريخ</th>
            <th>القيد</th>
            <th>البيان</th>
            <th className="n">مدين</th>
            <th className="n">دائن</th>
            <th className="n">الرصيد</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td colSpan={5}>رصيد أول المدة</td>
            <td className="n t-num">{formatAmount(data.opening)}</td>
          </tr>
          {data.lines.map((l, i) => (
            <tr key={`${l.entryId}-${i}`}>
              <td className="t-num">{formatDate(l.date)}</td>
              <td className="t-num">{l.number}</td>
              <td>{l.description ?? l.memo ?? ''}</td>
              <td className="n t-num">{formatAmount(l.debit)}</td>
              <td className="n t-num">{formatAmount(l.credit)}</td>
              <td className="n t-num">{formatAmount(l.balance)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={5}>رصيد آخر المدة</td>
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
      <table className="t-table">
        <tbody>
          <SectionRows title="الإيرادات" section={data.revenue} />
          <SectionRows title="المصروفات" section={data.expenses} />
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>صافي الدخل</td>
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
        <Alert tone="bad" title="الميزانية غير متوازنة. راجع القيود قبل الاعتماد." />
      ) : null}
      <div className="t-tablewrap">
        <table className="t-table">
          <tbody>
            <SectionRows title="الأصول" section={data.assets} />
            <SectionRows title="الخصوم" section={data.liabilities} />
            <SectionRows title="حقوق الملكية" section={data.equity} />
            <tr>
              <td colSpan={2}>نتيجة السنة غير المقفلة</td>
              <td className="n t-num">{formatAmount(data.equity.unclosedResult)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>إجمالي الخصوم وحقوق الملكية</td>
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
        <td colSpan={4} style={{ fontWeight: 700, background: 'var(--surface-2)' }}>
          {title}
        </td>
      </tr>
      {side.rows.map((r) => (
        <tr key={`${r.category}-${r.rate}`}>
          <td>{CATEGORY[r.category] ?? r.category}</td>
          <td className="n t-num">{r.rate}٪</td>
          <td className="n t-num">{formatAmount(r.net)}</td>
          <td className="n t-num">{formatAmount(r.tax)}</td>
        </tr>
      ))}
      <tr>
        <td colSpan={2}>إجمالي المستندات</td>
        <td className="n t-num">{formatAmount(side.net)}</td>
        <td className="n t-num">{formatAmount(side.tax)}</td>
      </tr>
      {Number(side.assets.tax) !== 0 ? (
        <tr>
          <td colSpan={2}>أصول ثابتة</td>
          <td className="n t-num">{formatAmount(side.assets.net)}</td>
          <td className="n t-num">{formatAmount(side.assets.tax)}</td>
        </tr>
      ) : null}
      {Number(side.other) !== 0 ? (
        <tr>
          <td colSpan={3} className="t-muted">
            حركات أخرى على حساب الضريبة (قيود يدوية وسداد وأرصدة افتتاحية)، لا تدخل في المستحق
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
        <table className="t-table">
          <thead>
            <tr>
              <th>الفئة</th>
              <th className="n">النسبة</th>
              <th className="n">المبلغ قبل الضريبة</th>
              <th className="n">الضريبة</th>
            </tr>
          </thead>
          <tbody>
            <VatRows title="المبيعات (ضريبة المخرجات)" side={data.sales} />
            <VatRows title="المشتريات (ضريبة المدخلات)" side={data.purchases} />
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>
                {Number(data.due) < 0 ? 'رصيد ضريبي لصالحك' : 'صافي الضريبة المستحقة'}
              </td>
              <td className="n t-num">{formatAmount(data.due)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="t-muted">
        أرقام مساعدة لتعبئة الإقرار من مستندات النظام. راجعها قبل تقديم الإقرار.
      </p>
    </>
  );
}
