'use client';

import { add } from '@trova/money';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  Facts,
  monthText,
  PAY,
  ReasonDialog,
  RUN_STATUS,
  SCHEME,
  useMay,
  useSave,
  type Loan,
  type PayDetail,
  type Salary,
} from '../../../../../components/hr/data';
import {
  LoanDialog,
  PayDetailsDialog,
  RepayDialog,
  SalaryDialog,
} from '../../../../../components/hr/pay-dialogs';
import {
  ConfirmDialog,
  Pending,
  StatusBadge,
  useLoad,
} from '../../../../../components/purchases/common';
import { useMoney } from '../../../../../components/sales/common';
import { Alert, Empty } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { today } from '../../../../../lib/ledger';
import { PAYROLL_WORDING } from '../../../../../lib/messages/hr';
import { tr, trx } from '../../../../../lib/i18n';

type Asking =
  | { what: 'salary' | 'pay' | 'loan' }
  | { what: 'removeSalary'; salary: Salary }
  | { what: 'reverseLoan' | 'repay'; loan: Loan }
  | { what: 'reverseRepayment'; repayment: NonNullable<Loan['repayments']>[number] };

const total = (s: Salary) => add(s.basic, s.housing, s.transport, s.other);

export default function EmployeePayPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const may = useMay();
  const { money } = useMoney();
  const loaded = useLoad(() => api<PayDetail>(`${PAY}/${id}`), id, PAYROLL_WORDING);
  const [asking, setAsking] = useState<Asking | null>(null);
  const { busy, error, save } = useSave();

  if (!loaded.data) return <Pending error={loaded.error} retry={loaded.reload} />;
  const e = loaded.data;
  const manage = may('payroll.runs.manage');
  const post = may('payroll.runs.post');
  const current = e.salaries.find((s) => s.effectiveFrom <= today()) ?? e.salaries.at(-1);
  const settled = e.slips.find((s) => s.kind === 'settlement');
  const close = () => setAsking(null);
  const done = () => {
    close();
    loaded.reload();
  };

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/payroll/employees">{tr('الأجور والسلف')}</Link>
          </p>
          <h1>{e.nameAr}</h1>
          <p>
            <span className="t-num">{e.code}</span> {e.jobTitle ?? ''}
          </p>
        </div>
        <div className="t-row t-push">
          {may('hr.employees.view') ? (
            <Link href={`/hr/${id}`} className="t-btn t-btn-secondary">
              {tr('ملف الموظف')}
            </Link>
          ) : null}
          {settled ? (
            <Link href={`/payroll/runs/${settled.runId}`} className="t-btn t-btn-secondary">
              {tr('التصفية النهائية')}
            </Link>
          ) : e.endDate && manage ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() =>
                void save(async () => {
                  const r = await api<{ id: string }>('/v1/payroll/settlements', {
                    method: 'POST',
                    body: { employeeId: id },
                  });
                  router.push(`/payroll/runs/${r.id}`);
                })
              }
            >
              {tr('إنشاء التصفية النهائية')}
            </button>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {e.endDate && !settled ? (
        <Alert
          tone="warn"
          title={tr(
            'آخر يوم عمل {date}. راتب شهره الأخير وبدل إجازاته ومكافأته في التصفية النهائية.',
            { date: formatDate(e.endDate) },
          )}
        />
      ) : null}
      <div className="t-leadpage">
        <div className="t-leadside">
          <section className="t-panel" aria-labelledby="h-salary">
            <div className="t-panel-h">
              <h2 id="h-salary">{tr('الراتب')}</h2>
              {manage ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm t-push"
                  onClick={() => setAsking({ what: 'salary' })}
                >
                  {current ? tr('تعديل الراتب') : tr('تحديد الراتب')}
                </button>
              ) : null}
            </div>
            {e.salaries.length === 0 ? (
              <Empty title={tr('لم يُحدد الراتب بعد')} icon="info" />
            ) : (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>{tr('يسري من')}</th>
                      <th className="n">{tr('الأساسي')}</th>
                      <th className="n">{tr('السكن')}</th>
                      <th className="n">{tr('النقل')}</th>
                      <th className="n">{tr('أخرى')}</th>
                      <th className="n">{tr('الإجمالي')}</th>
                      {manage ? <th aria-label={tr('إجراءات')} /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {e.salaries.map((s) => (
                      <tr key={s.id}>
                        <td className="t-num">
                          {formatDate(s.effectiveFrom)}{' '}
                          {s.id === current?.id ? (
                            <span className="t-badge is-ok">{tr('الحالي')}</span>
                          ) : null}
                        </td>
                        <td className="n t-num">{money(s.basic)}</td>
                        <td className="n t-num">{money(s.housing)}</td>
                        <td className="n t-num">{money(s.transport)}</td>
                        <td className="n t-num">{money(s.other)}</td>
                        <td className="n t-num">
                          <b>{money(total(s))}</b>
                        </td>
                        {manage ? (
                          <td className="n">
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              aria-label={tr('حذف راتب {date}', {
                                date: formatDate(s.effectiveFrom),
                              })}
                              onClick={() => setAsking({ what: 'removeSalary', salary: s })}
                            >
                              {tr('حذف')}
                            </button>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className="t-panel" aria-labelledby="h-slips">
            <div className="t-panel-h">
              <h2 id="h-slips">{tr('الرواتب السابقة')}</h2>
            </div>
            {e.slips.length === 0 ? (
              <p className="t-panel-b t-muted">{tr('لم يدخل في مسير بعد.')}</p>
            ) : (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>{tr('الشهر')}</th>
                      <th className="n">{tr('المستحقات')}</th>
                      <th className="n">{tr('الخصومات')}</th>
                      <th className="n">{tr('الصافي')}</th>
                      <th>{tr('الحالة')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.slips.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <Link className="t-num" href={`/payroll/runs/${s.runId}`}>
                            {monthText(s.month)}
                          </Link>{' '}
                          {s.kind === 'settlement' ? tr('تصفية') : ''}
                        </td>
                        <td className="n t-num">{money(s.gross)}</td>
                        <td className="n t-num">{money(s.deductions)}</td>
                        <td className="n t-num">{money(s.net)}</td>
                        <td>
                          {s.paid ? (
                            <span className="t-badge is-ok">{tr('صُرف')}</span>
                          ) : (
                            <StatusBadge status={s.status} of={RUN_STATUS} />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
        <div className="t-leadside">
          <section className="t-panel" aria-labelledby="h-pay">
            <div className="t-panel-h">
              <h2 id="h-pay">{tr('التأمينات والدفع')}</h2>
              {manage ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm t-push"
                  onClick={() => setAsking({ what: 'pay' })}
                >
                  {tr('تعديل')}
                </button>
              ) : null}
            </div>
            {e.pay ? (
              <Facts
                facts={[
                  [tr('التأمينات'), tr(SCHEME[e.pay.insuranceScheme])],
                  [
                    tr('الأجر المسجل'),
                    e.pay.insuredWage ? (
                      <span className="t-num">{money(e.pay.insuredWage)}</span>
                    ) : null,
                  ],
                  [tr('الإعفاء الضريبي'), e.pay.raisedTaxExemption ? tr('أعلى (إعاقة)') : null],
                  [tr('الدفع'), e.pay.payMethod === 'cash' ? tr('نقدًا') : tr('تحويل بنكي')],
                  [tr('البنك'), e.pay.payMethod === 'bank' ? e.pay.bankName : null],
                  [
                    tr('الآيبان'),
                    e.pay.payMethod === 'bank' && e.pay.iban ? (
                      <span className="t-num" dir="ltr">
                        {e.pay.iban}
                      </span>
                    ) : null,
                  ],
                ]}
              />
            ) : (
              <p className="t-panel-b">
                <span className="t-badge is-warn">{tr('لم تُحدد')}</span>{' '}
                {tr('لن تُخصم تأمينات حتى تحدد النظام.')}
              </p>
            )}
          </section>
          <section className="t-panel" aria-labelledby="h-loans">
            <div className="t-panel-h">
              <h2 id="h-loans">{tr('السلف')}</h2>
              {post && !e.endDate ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm t-push"
                  onClick={() => setAsking({ what: 'loan' })}
                >
                  {tr('سلفة جديدة')}
                </button>
              ) : null}
            </div>
            <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
              {e.loans.length === 0 ? <span className="t-muted">{tr('لا توجد سلف.')}</span> : null}
              {e.loans.map((l) => (
                <div key={l.id}>
                  <div className="t-row">
                    <b className="t-num">{money(l.amount)}</b>
                    <span className="t-num t-muted">{formatDate(l.date)}</span>
                    {l.reversed ? (
                      <span className="t-badge is-bad t-push">{tr('معكوسة')}</span>
                    ) : Number(l.left) === 0 ? (
                      <span className="t-badge is-ok t-push">{tr('مسددة')}</span>
                    ) : (
                      <span className="t-badge is-warn t-push">
                        {tr('متبقي {amount}', { amount: money(l.left) })}
                      </span>
                    )}
                  </div>
                  <div className="t-row t-muted">
                    <span>
                      {trx('قسط {amount} من {month}', {
                        amount: <span className="t-num">{money(l.installment)}</span>,
                        month: <span className="t-num">{monthText(l.startMonth)}</span>,
                      })}
                      {l.memo ? `${tr('،')} ${l.memo}` : ''}
                    </span>
                    {post && !l.reversed && Number(l.left) > 0 ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm t-push"
                        aria-label={tr('سداد سلفة {date}', { date: formatDate(l.date) })}
                        onClick={() => setAsking({ what: 'repay', loan: l })}
                      >
                        {tr('سداد', undefined, 'do')}
                      </button>
                    ) : null}
                    {post && !l.reversed && Number(l.left) === Number(l.amount) ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm t-push"
                        aria-label={tr('عكس سلفة {date}', { date: formatDate(l.date) })}
                        onClick={() => setAsking({ what: 'reverseLoan', loan: l })}
                      >
                        {tr('عكس')}
                      </button>
                    ) : null}
                  </div>
                  {(l.repayments ?? []).map((p) => (
                    <div className="t-row t-muted" key={p.id}>
                      <span>
                        {trx('سداد {amount} في {date}', {
                          amount: <span className="t-num">{money(p.amount)}</span>,
                          date: <span className="t-num">{formatDate(p.date)}</span>,
                        })}
                      </span>
                      {p.reversed ? (
                        <span className="t-badge is-bad t-push">{tr('معكوس')}</span>
                      ) : post ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm t-push"
                          aria-label={tr('عكس سداد {date}', { date: formatDate(p.date) })}
                          onClick={() => setAsking({ what: 'reverseRepayment', repayment: p })}
                        >
                          {tr('عكس السداد')}
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
      {asking?.what === 'salary' ? (
        <SalaryDialog id={id} last={e.salaries[0]} onClose={close} onSaved={done} />
      ) : asking?.what === 'pay' ? (
        <PayDetailsDialog id={id} pay={e.pay} onClose={close} onSaved={done} />
      ) : asking?.what === 'loan' ? (
        <LoanDialog id={id} onClose={close} onSaved={done} />
      ) : asking?.what === 'repay' ? (
        <RepayDialog
          loanId={asking.loan.id}
          left={asking.loan.left}
          onClose={close}
          onSaved={done}
        />
      ) : asking?.what === 'reverseRepayment' ? (
        <ReasonDialog
          title={tr('عكس السداد')}
          path={`/v1/payroll/loan-repayments/${asking.repayment.id}/reverse`}
          onClose={close}
          onDone={done}
        >
          {tr('يُرحَّل قيد عكسي بقيمة {amount}، ويعود المبلغ متبقيًا على السلفة.', {
            amount: money(asking.repayment.amount),
          })}
        </ReasonDialog>
      ) : asking?.what === 'removeSalary' ? (
        <ConfirmDialog
          danger
          title={tr('حذف الراتب')}
          confirm={tr('حذف')}
          busy={busy}
          onClose={close}
          onConfirm={() =>
            void save(async () => {
              await api(`/v1/payroll/salaries/${asking.salary.id}`, { method: 'DELETE' });
            }).then(done)
          }
        >
          {tr('يُحذف الراتب الساري من {date}، ويُحسب بالراتب السابق له. الأشهر المرحّلة لا تتغير.', {
            date: formatDate(asking.salary.effectiveFrom),
          })}
        </ConfirmDialog>
      ) : asking?.what === 'reverseLoan' ? (
        <ReasonDialog
          title={tr('عكس السلفة')}
          path={`/v1/payroll/loans/${asking.loan.id}/reverse`}
          onClose={close}
          onDone={done}
        >
          {tr('يُرحَّل قيد عكسي بقيمة {amount}، ولا تُخصم أقساطها.', {
            amount: money(asking.loan.amount),
          })}
        </ReasonDialog>
      ) : null}
    </>
  );
}
