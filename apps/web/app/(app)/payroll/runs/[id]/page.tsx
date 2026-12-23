'use client';

import { add } from '@trova/money';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  Facts,
  ReasonDialog,
  RUN_STATUS,
  RUNS,
  runTitle,
  useBranches,
  useMay,
  useSave,
  type Run,
  type Slip,
} from '../../../../../components/hr/data';
import { PayRunDialog } from '../../../../../components/hr/pay-run-dialog';
import { Payslips } from '../../../../../components/hr/payslips';
import { SlipDialog } from '../../../../../components/hr/slip-dialog';
import {
  ConfirmDialog,
  Pending,
  StatusBadge,
  useLoad,
} from '../../../../../components/purchases/common';
import { useMoney } from '../../../../../components/sales/common';
import { Alert } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { saveXlsx } from '../../../../../lib/import/save';
import type { Cell } from '../../../../../lib/import/table';
import { PAYROLL_WORDING } from '../../../../../lib/messages/hr';

type Asking =
  | { what: 'post' | 'delete' | 'reverse' | 'pay' }
  | { what: 'slip' | 'remove'; slip: Slip }
  | { what: 'unpay'; id: string; amount: string };

/** The columns banks ask for; each bank's own layout still has to be matched by hand. */
function transferSheet(run: Run, money: (v: string) => string): Cell[][] {
  const of = (s: Slip, ...kinds: string[]) =>
    add('0', ...s.items.filter((i) => kinds.includes(i.kind)).map((i) => i.amount));
  const plain = (v: string) => ({ amount: money(v).replace(/,/g, '') });
  return [
    [
      ...['رقم الموظف', 'الاسم', 'رقم الهوية', 'طريقة الدفع', 'البنك', 'الآيبان'],
      ...['الأساسي', 'السكن', 'مستحقات أخرى', 'الخصومات', 'الصافي'],
    ],
    ...run.slips.map((s) => {
      const others = s.items.filter(
        (i) => i.side === 'earning' && i.kind !== 'basic' && i.kind !== 'housing',
      );
      return [
        s.employee.code,
        s.employee.nameAr,
        s.employee.nationalId ?? '',
        s.employee.pay?.payMethod === 'cash' ? 'نقدًا' : 'تحويل',
        s.employee.pay?.bankName ?? '',
        s.employee.pay?.iban ?? '',
        plain(of(s, 'basic')),
        plain(of(s, 'housing')),
        plain(add('0', ...others.map((i) => i.amount))),
        plain(s.deductions),
        plain(s.net),
      ];
    }),
  ];
}

export default function RunPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const may = useMay();
  const { money, currency } = useMoney();
  const { branchName } = useBranches();
  const path = `${RUNS}/${id}`;
  const loaded = useLoad(() => api<Run>(path), id, PAYROLL_WORDING);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // What the next print holds. Ctrl+P prints everyone.
  const [printing, setPrinting] = useState<Slip | 'all' | null>(null);
  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(null);
  }, [printing]);
  const { busy, error, save } = useSave();

  if (!loaded.data) return <Pending error={loaded.error} retry={loaded.reload} />;
  const r = loaded.data;
  const draft = r.status === 'draft';
  const edit = draft && may('payroll.runs.manage');
  const post = may('payroll.runs.post');
  const sum = (key: 'gross' | 'deductions' | 'net' | 'employerCost') =>
    add('0', ...r.slips.map((s) => s[key]));
  const unpaid = r.slips.filter((s) => !s.paid && Number(s.net) > 0);
  const paid = r.payments.some((p) => !p.reversed);
  const title = runTitle(r, r.slips[0]?.employee.nameAr);
  const done = (text?: string) => {
    setAsking(null);
    setNotice(text ?? null);
    loaded.reload();
  };
  const act = async (fn: () => Promise<string | void>) => {
    let text: string | void;
    await save(async () => {
      text = await fn();
    });
    done(text!);
  };

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/payroll">مسيرات الرواتب</Link>
          </p>
          <h1>{title}</h1>
        </div>
        <div className="t-row t-push">
          <StatusBadge status={r.status} of={RUN_STATUS} />
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => setPrinting('all')}
          >
            طباعة القسائم
          </button>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => saveXlsx(`payroll-${r.month}.xlsx`, 'الرواتب', transferSheet(r, money))}
          >
            ملف Excel للتحويل
          </button>
          {edit ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api(`${path}/recalculate`, { method: 'POST' });
                  return 'أُعيد الحساب على البيانات الحالية.';
                })
              }
            >
              إعادة الحساب
            </button>
          ) : null}
          {draft && post ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => setAsking({ what: 'post' })}
            >
              ترحيل
            </button>
          ) : null}
          {r.status === 'posted' && post && unpaid.length > 0 ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setAsking({ what: 'pay' })}
            >
              صرف الرواتب
            </button>
          ) : null}
        </div>
      </div>
      {(error ?? loaded.error) ? <Alert tone="bad" title={(error ?? loaded.error)!} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      {r.reversalReason ? <Alert tone="warn" title={`سبب العكس: ${r.reversalReason}`} /> : null}
      <section className="t-panel t-stats">
        {(
          [
            ['المستحقات', sum('gross')],
            ['الخصومات', sum('deductions')],
            ['صافي الموظفين', sum('net')],
            ['تأمينات على الشركة', sum('employerCost')],
          ] as const
        ).map(([label, value]) => (
          <div className="t-stat" key={label}>
            <span className="t-stat-l">{label}</span>
            <span className="t-stat-v t-num" style={{ fontSize: 22 }}>
              {money(value)} <small>{currency}</small>
            </span>
          </div>
        ))}
      </section>
      <section className="t-panel" aria-label="الموظفون">
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>الموظف</th>
                <th className="n">المستحقات</th>
                <th className="n">الخصومات</th>
                <th className="n">الصافي</th>
                <th>ملاحظات</th>
              </tr>
            </thead>
            <tbody>
              {r.slips.map((s) => (
                <tr key={s.id}>
                  <td>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => setAsking({ what: 'slip', slip: s })}
                    >
                      {s.employee.nameAr}
                    </button>{' '}
                    <span className="t-num t-muted">{s.employee.code}</span>
                  </td>
                  <td className="n t-num">{money(s.gross)}</td>
                  <td className="n t-num">{money(s.deductions)}</td>
                  <td className="n t-num">
                    <b>{money(s.net)}</b>
                  </td>
                  <td>
                    {s.warnings.length ? (
                      <span className="t-badge is-warn">يحتاج مراجعة</span>
                    ) : null}{' '}
                    {r.status === 'posted' && Number(s.net) > 0 ? (
                      <span className={`t-badge ${s.paid ? 'is-ok' : ''}`}>
                        {s.paid ? 'صُرف' : 'لم يُصرف'}
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="t-leadpage">
        <section className="t-panel" aria-labelledby="h-payments">
          <div className="t-panel-h">
            <h2 id="h-payments">عمليات الصرف</h2>
          </div>
          {r.payments.length === 0 ? (
            <p className="t-panel-b t-muted">
              {r.status === 'posted' ? 'لم يُصرف شيء بعد.' : 'الصرف بعد الترحيل.'}
            </p>
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <tbody>
                  {r.payments.map((p) => (
                    <tr key={p.id}>
                      <td className="t-num">{formatDate(p.date)}</td>
                      <td className="n t-num">{money(p.amount)}</td>
                      <td className="n">
                        {p.reversed ? (
                          <span className="t-badge is-bad">معكوس</span>
                        ) : post ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setAsking({ what: 'unpay', id: p.id, amount: p.amount })}
                          >
                            عكس الصرف
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="t-panel" aria-labelledby="h-run">
          <div className="t-panel-h">
            <h2 id="h-run">البيانات</h2>
          </div>
          <Facts
            facts={[
              ['الرقم', r.number ? <span className="t-num">{r.number}</span> : null],
              ['تاريخ القيد', <span className="t-num">{formatDate(r.date)}</span>],
              ['الفرع', branchName(r.branchId)],
              [
                'القيد',
                r.journalEntryId && may('accounting.journal.view') ? (
                  <Link href={`/accounting/journal/${r.journalEntryId}`}>فتح القيد</Link>
                ) : null,
              ],
            ]}
          />
          {edit || (r.status === 'posted' && post && !paid) ? (
            <div className="t-panel-f">
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                onClick={() => setAsking({ what: edit ? 'delete' : 'reverse' })}
              >
                {edit ? 'حذف المسودة' : 'عكس المسير'}
              </button>
            </div>
          ) : null}
        </section>
      </div>
      <Payslips run={r} slips={printing && printing !== 'all' ? [printing] : r.slips} />
      {asking?.what === 'slip' ? (
        <SlipDialog
          run={r}
          slip={asking.slip}
          editable={edit}
          onClose={() => setAsking(null)}
          onSaved={() => done('حُفظت التعديلات وأُعيد الحساب.')}
          onPrint={() => setPrinting(asking.slip)}
          onRemove={
            edit && r.slips.length > 1
              ? () => setAsking({ what: 'remove', slip: asking.slip })
              : undefined
          }
        />
      ) : asking?.what === 'remove' ? (
        <ConfirmDialog
          title="إزالة من المسير"
          confirm="إزالة"
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void act(async () => {
              await api(`${path}/slips/${asking.slip.id}`, { method: 'DELETE' });
            })
          }
        >
          لن يُصرف راتب {asking.slip.employee.nameAr} في هذا المسير. يمكنك إنشاء مسير آخر له لنفس
          الشهر.
        </ConfirmDialog>
      ) : asking?.what === 'post' ? (
        <ConfirmDialog
          title="ترحيل المسير"
          confirm="ترحيل"
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void act(async () => {
              const res = await api<{ status: string; number?: string }>(`${path}/post`, {
                method: 'POST',
              });
              return res.status === 'posted'
                ? `رُحّل المسير برقم ${res.number}.`
                : 'أُرسل المسير للموافقة، ويُرحّل عند اعتماده.';
            })
          }
        >
          يُرحَّل قيد بصافي {money(sum('net'))} {currency} مستحقًا للموظفين. بعد الترحيل لا يُعدّل المسير،
          ويمكن عكسه قبل الصرف.
        </ConfirmDialog>
      ) : asking?.what === 'delete' ? (
        <ConfirmDialog
          danger
          title="حذف المسودة"
          confirm="حذف"
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void save(async () => {
              await api(path, { method: 'DELETE' });
              router.push('/payroll');
            }).then((ok) => !ok && setAsking(null))
          }
        >
          تُحذف المسودة وما كُتب فيها من غياب ومكافآت. لا يتأثر أي قيد.
        </ConfirmDialog>
      ) : asking?.what === 'pay' ? (
        <PayRunDialog
          run={r}
          onClose={() => setAsking(null)}
          onPaid={() => done('سُجّل صرف الرواتب.')}
        />
      ) : asking?.what === 'reverse' ? (
        <ReasonDialog
          title="عكس المسير"
          path={`${path}/reverse`}
          onClose={() => setAsking(null)}
          onDone={() => done('عُكس المسير، ويمكنك إنشاء مسير الشهر من جديد.')}
        >
          يُرحَّل قيد عكسي بنفس التاريخ، وتعود أقساط السلف كما كانت.
        </ReasonDialog>
      ) : asking?.what === 'unpay' ? (
        <ReasonDialog
          title="عكس الصرف"
          path={`/v1/payroll/payments/${asking.id}/reverse`}
          onClose={() => setAsking(null)}
          onDone={() => done('عُكس الصرف.')}
        >
          يُرحَّل قيد عكسي بقيمة {money(asking.amount)}، وتعود هذه الرواتب مستحقة.
        </ReasonDialog>
      ) : null}
    </>
  );
}
