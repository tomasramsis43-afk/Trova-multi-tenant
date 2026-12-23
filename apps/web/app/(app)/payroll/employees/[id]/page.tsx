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

type Asking =
  | { what: 'salary' | 'pay' | 'loan' }
  | { what: 'removeSalary'; salary: Salary }
  | { what: 'reverseLoan'; loan: Loan };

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
            <Link href="/payroll/employees">الأجور والسلف</Link>
          </p>
          <h1>{e.nameAr}</h1>
          <p>
            <span className="t-num">{e.code}</span> {e.jobTitle ?? ''}
          </p>
        </div>
        <div className="t-row t-push">
          {may('hr.employees.view') ? (
            <Link href={`/hr/${id}`} className="t-btn t-btn-secondary">
              ملف الموظف
            </Link>
          ) : null}
          {settled ? (
            <Link href={`/payroll/runs/${settled.runId}`} className="t-btn t-btn-secondary">
              التصفية النهائية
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
              إنشاء التصفية النهائية
            </button>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {e.endDate && !settled ? (
        <Alert
          tone="warn"
          title={`آخر يوم عمل ${formatDate(e.endDate)}. راتب شهره الأخير وبدل إجازاته ومكافأته في التصفية النهائية.`}
        />
      ) : null}
      <div className="t-leadpage">
        <div className="t-leadside">
          <section className="t-panel" aria-labelledby="h-salary">
            <div className="t-panel-h">
              <h2 id="h-salary">الراتب</h2>
              {manage ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm t-push"
                  onClick={() => setAsking({ what: 'salary' })}
                >
                  {current ? 'تعديل الراتب' : 'تحديد الراتب'}
                </button>
              ) : null}
            </div>
            {e.salaries.length === 0 ? (
              <Empty title="لم يُحدد الراتب بعد" icon="info" />
            ) : (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>يسري من</th>
                      <th className="n">الأساسي</th>
                      <th className="n">السكن</th>
                      <th className="n">النقل</th>
                      <th className="n">أخرى</th>
                      <th className="n">الإجمالي</th>
                      {manage ? <th aria-label="إجراءات" /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {e.salaries.map((s) => (
                      <tr key={s.id}>
                        <td className="t-num">
                          {formatDate(s.effectiveFrom)}{' '}
                          {s.id === current?.id ? (
                            <span className="t-badge is-ok">الحالي</span>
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
                              aria-label={`حذف راتب ${formatDate(s.effectiveFrom)}`}
                              onClick={() => setAsking({ what: 'removeSalary', salary: s })}
                            >
                              حذف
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
              <h2 id="h-slips">الرواتب السابقة</h2>
            </div>
            {e.slips.length === 0 ? (
              <p className="t-panel-b t-muted">لم يدخل في مسير بعد.</p>
            ) : (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>الشهر</th>
                      <th className="n">المستحقات</th>
                      <th className="n">الخصومات</th>
                      <th className="n">الصافي</th>
                      <th>الحالة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.slips.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <Link className="t-num" href={`/payroll/runs/${s.runId}`}>
                            {monthText(s.month)}
                          </Link>{' '}
                          {s.kind === 'settlement' ? 'تصفية' : ''}
                        </td>
                        <td className="n t-num">{money(s.gross)}</td>
                        <td className="n t-num">{money(s.deductions)}</td>
                        <td className="n t-num">{money(s.net)}</td>
                        <td>
                          {s.paid ? (
                            <span className="t-badge is-ok">صُرف</span>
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
              <h2 id="h-pay">التأمينات والدفع</h2>
              {manage ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm t-push"
                  onClick={() => setAsking({ what: 'pay' })}
                >
                  تعديل
                </button>
              ) : null}
            </div>
            {e.pay ? (
              <Facts
                facts={[
                  ['التأمينات', SCHEME[e.pay.insuranceScheme]],
                  [
                    'الأجر المسجل',
                    e.pay.insuredWage ? (
                      <span className="t-num">{money(e.pay.insuredWage)}</span>
                    ) : null,
                  ],
                  ['الإعفاء الضريبي', e.pay.raisedTaxExemption ? 'أعلى (إعاقة)' : null],
                  ['الدفع', e.pay.payMethod === 'cash' ? 'نقدًا' : 'تحويل بنكي'],
                  ['البنك', e.pay.payMethod === 'bank' ? e.pay.bankName : null],
                  [
                    'الآيبان',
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
                <span className="t-badge is-warn">لم تُحدد</span> لن تُخصم تأمينات حتى تحدد النظام.
              </p>
            )}
          </section>
          <section className="t-panel" aria-labelledby="h-loans">
            <div className="t-panel-h">
              <h2 id="h-loans">السلف</h2>
              {post && !e.endDate ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm t-push"
                  onClick={() => setAsking({ what: 'loan' })}
                >
                  سلفة جديدة
                </button>
              ) : null}
            </div>
            <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
              {e.loans.length === 0 ? <span className="t-muted">لا توجد سلف.</span> : null}
              {e.loans.map((l) => (
                <div key={l.id}>
                  <div className="t-row">
                    <b className="t-num">{money(l.amount)}</b>
                    <span className="t-num t-muted">{formatDate(l.date)}</span>
                    {l.reversed ? (
                      <span className="t-badge is-bad t-push">معكوسة</span>
                    ) : Number(l.left) === 0 ? (
                      <span className="t-badge is-ok t-push">مسددة</span>
                    ) : (
                      <span className="t-badge is-warn t-push">متبقي {money(l.left)}</span>
                    )}
                  </div>
                  <div className="t-row t-muted">
                    <span>
                      قسط <span className="t-num">{money(l.installment)}</span> من{' '}
                      <span className="t-num">{monthText(l.startMonth)}</span>
                      {l.memo ? `، ${l.memo}` : ''}
                    </span>
                    {post && !l.reversed && Number(l.left) === Number(l.amount) ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm t-push"
                        aria-label={`عكس سلفة ${formatDate(l.date)}`}
                        onClick={() => setAsking({ what: 'reverseLoan', loan: l })}
                      >
                        عكس
                      </button>
                    ) : null}
                  </div>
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
      ) : asking?.what === 'removeSalary' ? (
        <ConfirmDialog
          danger
          title="حذف الراتب"
          confirm="حذف"
          busy={busy}
          onClose={close}
          onConfirm={() =>
            void save(async () => {
              await api(`/v1/payroll/salaries/${asking.salary.id}`, { method: 'DELETE' });
            }).then(done)
          }
        >
          يُحذف الراتب الساري من {formatDate(asking.salary.effectiveFrom)}، ويُحسب بالراتب السابق له.
          الأشهر المرحّلة لا تتغير.
        </ConfirmDialog>
      ) : asking?.what === 'reverseLoan' ? (
        <ReasonDialog
          title="عكس السلفة"
          path={`/v1/payroll/loans/${asking.loan.id}/reverse`}
          onClose={close}
          onDone={done}
        >
          يُرحَّل قيد عكسي بقيمة {money(asking.loan.amount)}، ولا تُخصم أقساطها.
        </ReasonDialog>
      ) : null}
    </>
  );
}
