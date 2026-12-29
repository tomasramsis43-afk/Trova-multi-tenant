'use client';

import { useState } from 'react';
import {
  ConfirmDialog,
  latin,
  Messages,
  useAction,
  useLoad,
} from '../../../../components/sales/common';
import { Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const URL = '/v1/sales/commissions';
const PERCENT = /^\d{1,3}(\.\d{1,3})?$/;
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

interface Row {
  id: string;
  name: string;
  plan: {
    salesPercent: string;
    collectPercent: string;
    target: string | null;
    overPercent: string;
  } | null;
  approved: boolean;
  figures: {
    sales: string;
    collected: string;
    earlierSales?: string;
    earlierCollected?: string;
    salesPart: string;
    collectPart: string;
    overPart: string;
    amount: string;
  };
}
interface Report {
  rows: Row[];
  accounts: Record<'expense' | 'payable', { id: string; code: string; name: string }[]>;
}

/** The month before this one: commission is approved once a month has ended. */
function lastMonth(): string {
  const d = new Date();
  d.setDate(0);
  return d.toLocaleDateString('en-CA').slice(0, 7);
}

export default function CommissionsPage() {
  const { access } = useSession();
  const mayApprove = can(access, 'accounting.journal.post');
  const mayPlan = can(access, 'sales.settings.manage');
  const [asking, setAsking] = useState<Row | null>(null);
  const [month, setMonth] = useState(lastMonth());
  const report = useLoad(() => api<Report>(`${URL}?month=${month}`), month);
  const [expense, setExpense] = useState('');
  const [payable, setPayable] = useState('');
  const { busy, error, notice, run } = useAction();
  const [editing, setEditing] = useState<string | null>(null);

  async function approve(row: Row) {
    const ok = await run(async () => {
      await api(`${URL}/approve`, {
        method: 'POST',
        body: {
          salespersonId: row.id,
          month,
          amount: row.figures.amount,
          expenseAccountId: expense,
          payableAccountId: payable,
        },
      });
      return tr('اعتُمدت العمولة وسُجِّل قيدها.');
    });
    if (ok) report.reload();
  }

  const account = (
    kind: 'expense' | 'payable',
    label: string,
    value: string,
    set: (v: string) => void,
  ) => (
    <SelectField label={label} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{tr('اختر')}</option>
      {report.data?.accounts[kind].map((a) => (
        <option key={a.id} value={a.id}>
          {a.code} · {a.name}
        </option>
      ))}
    </SelectField>
  );

  return (
    <>
      <div className="t-ph">
        <h1>{tr('عمولات المبيعات')}</h1>
      </div>
      <p className="t-muted">
        {tr(
          'المبيعات قبل الضريبة بعد المرتجعات، والتحصيل (شامل الضريبة) من فواتير موظف المبيعات، حسب تاريخ المستند.',
        )}
      </p>
      <Messages error={error ?? report.error} notice={notice} />
      <div className="t-row">
        <Field
          label={tr('الشهر')}
          type="month"
          value={month}
          onChange={(e) => {
            if (e.target.value) setMonth(e.target.value);
          }}
        />
        {mayApprove ? account('expense', tr('حساب مصروف العمولة'), expense, setExpense) : null}
        {mayApprove ? account('payable', tr('حساب العمولة المستحقة'), payable, setPayable) : null}
      </div>
      {!report.data ? (
        <Loading />
      ) : !report.data.rows.length ? (
        <Empty title={tr('لا يوجد موظفو مبيعات بعد')} icon="info" />
      ) : (
        <section className="t-panel">
          <ul className="t-list">
            {report.data.rows.map((r) => (
              <li key={r.id} className="t-list-row">
                <div className="t-row">
                  <span>
                    <strong>{r.name}</strong>
                    <span className="t-muted" style={{ display: 'block' }}>
                      {tr('المبيعات')} {r.figures.sales} · {tr('المحصّل')} {r.figures.collected}
                    </span>
                    {Number(r.figures.earlierSales ?? 0) ||
                    Number(r.figures.earlierCollected ?? 0) ? (
                      <span className="t-muted" style={{ display: 'block' }}>
                        {tr('من شهور سابقة بعد اعتمادها')}: {tr('المبيعات')}{' '}
                        {r.figures.earlierSales} · {tr('المحصّل')} {r.figures.earlierCollected}
                      </span>
                    ) : null}
                    <span className="t-muted" style={{ display: 'block' }}>
                      {tr('على المبيعات')} {r.figures.salesPart} · {tr('على التحصيل')}{' '}
                      {r.figures.collectPart} · {tr('فوق الهدف')} {r.figures.overPart}
                    </span>
                  </span>
                  <span className="t-push">
                    <strong>{r.figures.amount}</strong>
                  </span>
                  {r.approved ? <span className="t-muted">{tr('معتمدة')}</span> : null}
                  {mayPlan ? (
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      onClick={() => setEditing(editing === r.id ? null : r.id)}
                    >
                      {tr('النسب')}
                    </button>
                  ) : null}
                  {!r.approved && mayApprove && Number(r.figures.amount) > 0 ? (
                    <button
                      type="button"
                      className="t-btn"
                      disabled={busy || !expense || !payable}
                      onClick={() => setAsking(r)}
                    >
                      {tr('اعتماد')}
                    </button>
                  ) : null}
                </div>
                {editing === r.id ? (
                  <PlanForm
                    row={r}
                    onSaved={() => {
                      setEditing(null);
                      report.reload();
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
      {asking ? (
        <ConfirmDialog
          title={tr('اعتماد العمولة')}
          confirm={tr('اعتماد')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => {
            void approve(asking).then(() => setAsking(null));
          }}
        >
          <p>
            {asking.name}: {asking.figures.amount}.{' '}
            {tr('يُنشئ الاعتماد قيدًا محاسبيًا، ولا يمكن إلغاؤه من هنا.')}
          </p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function PlanForm({ row, onSaved }: { row: Row; onSaved: () => void }) {
  const [sales, setSales] = useState(row.plan?.salesPercent ?? '0');
  const [collect, setCollect] = useState(row.plan?.collectPercent ?? '0');
  const [target, setTarget] = useState(row.plan?.target ?? '');
  const [over, setOver] = useState(row.plan?.overPercent ?? '0');
  const { busy, error, run } = useAction();
  const percent = (v: string) => PERCENT.test(v) && Number(v) <= 100;
  const valid =
    percent(sales) &&
    percent(collect) &&
    percent(over) &&
    (target === '' || (MONEY.test(target) && Number(target) > 0));
  const field = (label: string, value: string, set: (v: string) => void) => (
    <Field
      label={label}
      inputMode="decimal"
      dir="ltr"
      value={value}
      onChange={(e) => set(latin(e.target.value))}
    />
  );
  return (
    <form
      className="t-row"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        void run(async () => {
          await api(`${URL}/plans/${row.id}`, {
            method: 'PUT',
            body: {
              salesPercent: sales,
              collectPercent: collect,
              target: target || null,
              overPercent: over,
            },
          });
        }).then((ok) => ok && onSaved());
      }}
    >
      <Messages error={error} />
      {field(tr('نسبة على المبيعات %'), sales, setSales)}
      {field(tr('نسبة على التحصيل %'), collect, setCollect)}
      {field(tr('الهدف الشهري (اختياري)'), target, setTarget)}
      {field(tr('نسبة إضافية فوق الهدف %'), over, setOver)}
      <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
        {tr('حفظ النسب')}
      </button>
    </form>
  );
}
