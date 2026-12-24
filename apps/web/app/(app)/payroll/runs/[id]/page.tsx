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
import { BankTransfer } from '../../../../../components/hr/bank-file';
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
import { tr } from '../../../../../lib/i18n';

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
      ...['رقم الموظف', 'الاسم', 'رقم الهوية', 'طريقة الدفع', 'البنك', 'الآيبان'], // i18n-ignore
      ...['الأساسي', 'السكن', 'مستحقات أخرى', 'الخصومات', 'الصافي'], // i18n-ignore
    ],
    ...run.slips.map((s) => {
      const others = s.items.filter(
        (i) => i.side === 'earning' && i.kind !== 'basic' && i.kind !== 'housing',
      );
      return [
        s.employee.code,
        s.employee.nameAr,
        s.employee.nationalId ?? '',
        s.employee.pay?.payMethod === 'cash' ? 'نقدًا' : 'تحويل', // i18n-ignore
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
            <Link href="/payroll">{tr('مسيرات الرواتب')}</Link>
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
            {tr('طباعة القسائم')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() =>
              saveXlsx(
                `payroll-${r.month}.xlsx`,
                'الرواتب', // i18n-ignore
                transferSheet(r, money),
              )
            }
          >
            {tr('كشف المسير (Excel)')}
          </button>
          {edit ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api(`${path}/recalculate`, { method: 'POST' });
                  return tr('أُعيد الحساب على البيانات الحالية.');
                })
              }
            >
              {tr('إعادة الحساب')}
            </button>
          ) : null}
          {draft && post ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() => setAsking({ what: 'post' })}
            >
              {tr('ترحيل', undefined, 'post')}
            </button>
          ) : null}
          {r.status === 'posted' && post && unpaid.length > 0 ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setAsking({ what: 'pay' })}
            >
              {tr('صرف الرواتب', undefined, 'do')}
            </button>
          ) : null}
        </div>
      </div>
      {(error ?? loaded.error) ? <Alert tone="bad" title={(error ?? loaded.error)!} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      {r.reversalReason ? (
        <Alert tone="warn" title={tr('سبب العكس: {reason}', { reason: r.reversalReason })} />
      ) : null}
      <section className="t-panel t-stats">
        {(
          [
            [tr('المستحقات'), sum('gross')],
            [tr('الخصومات'), sum('deductions')],
            [tr('صافي الموظفين'), sum('net')],
            [tr('تأمينات على الشركة'), sum('employerCost')],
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
      <section className="t-panel" aria-label={tr('الموظفون')}>
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('الموظف')}</th>
                <th className="n">{tr('المستحقات')}</th>
                <th className="n">{tr('الخصومات')}</th>
                <th className="n">{tr('الصافي')}</th>
                <th>{tr('ملاحظات')}</th>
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
                      <span className="t-badge is-warn">{tr('يحتاج مراجعة')}</span>
                    ) : null}{' '}
                    {r.status === 'posted' && Number(s.net) > 0 ? (
                      <span className={`t-badge ${s.paid ? 'is-ok' : ''}`}>
                        {s.paid ? tr('صُرف') : tr('لم يُصرف', undefined, 'pay')}
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {r.status === 'posted' ? <BankTransfer runId={id} /> : null}
      <div className="t-leadpage">
        <section className="t-panel" aria-labelledby="h-payments">
          <div className="t-panel-h">
            <h2 id="h-payments">{tr('عمليات الصرف')}</h2>
          </div>
          {r.payments.length === 0 ? (
            <p className="t-panel-b t-muted">
              {r.status === 'posted' ? tr('لم يُصرف شيء بعد.') : tr('الصرف بعد الترحيل.')}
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
                          <span className="t-badge is-bad">{tr('معكوس')}</span>
                        ) : post ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setAsking({ what: 'unpay', id: p.id, amount: p.amount })}
                          >
                            {tr('عكس الصرف')}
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
            <h2 id="h-run">{tr('البيانات')}</h2>
          </div>
          <Facts
            facts={[
              [tr('الرقم'), r.number ? <span className="t-num">{r.number}</span> : null],
              [tr('تاريخ القيد'), <span className="t-num">{formatDate(r.date)}</span>],
              [tr('الفرع'), branchName(r.branchId)],
              [
                tr('مخصص نهاية الخدمة (تقديري)'),
                r.status === 'posted' && Number(r.provision ?? 0) !== 0 ? (
                  <span className="t-num">{money(r.provision!)}</span>
                ) : null,
              ],
              [
                tr('القيد'),
                r.journalEntryId && may('accounting.journal.view') ? (
                  <Link href={`/accounting/journal/${r.journalEntryId}`}>{tr('فتح القيد')}</Link>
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
                {edit ? tr('حذف المسودة') : tr('عكس المسير')}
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
          onSaved={() => done(tr('حُفظت التعديلات وأُعيد الحساب.'))}
          onPrint={() => setPrinting(asking.slip)}
          onRemove={
            edit && r.slips.length > 1
              ? () => setAsking({ what: 'remove', slip: asking.slip })
              : undefined
          }
        />
      ) : asking?.what === 'remove' ? (
        <ConfirmDialog
          title={tr('إزالة من المسير')}
          confirm={tr('إزالة')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void act(async () => {
              await api(`${path}/slips/${asking.slip.id}`, { method: 'DELETE' });
            })
          }
        >
          {tr('لن يُصرف راتب {name} في هذا المسير. يمكنك إنشاء مسير آخر له لنفس الشهر.', {
            name: asking.slip.employee.nameAr,
          })}
        </ConfirmDialog>
      ) : asking?.what === 'post' ? (
        <ConfirmDialog
          title={tr('ترحيل المسير')}
          confirm={tr('ترحيل', undefined, 'post')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void act(async () => {
              const res = await api<{ status: string; number?: string }>(`${path}/post`, {
                method: 'POST',
              });
              return res.status === 'posted'
                ? tr('رُحّل المسير برقم {number}.', { number: res.number ?? '' })
                : tr('أُرسل المسير للموافقة، ويُرحّل عند اعتماده.');
            })
          }
        >
          {tr(
            'يُرحَّل قيد بصافي {amount} {currency} مستحقًا للموظفين. بعد الترحيل لا يُعدّل المسير، ويمكن عكسه قبل الصرف.',
            { amount: money(sum('net')), currency },
          )}
          {r.provisionEnabled
            ? ` ${tr('ويُرحَّل معه مخصص نهاية الخدمة للشهر، وهو تقديري يحتاج مراجعة المحاسب.')}`
            : null}
        </ConfirmDialog>
      ) : asking?.what === 'delete' ? (
        <ConfirmDialog
          danger
          title={tr('حذف المسودة')}
          confirm={tr('حذف')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void save(async () => {
              await api(path, { method: 'DELETE' });
              router.push('/payroll');
            }).then((ok) => !ok && setAsking(null))
          }
        >
          {tr('تُحذف المسودة وما كُتب فيها من غياب ومكافآت. لا يتأثر أي قيد.')}
        </ConfirmDialog>
      ) : asking?.what === 'pay' ? (
        <PayRunDialog
          run={r}
          onClose={() => setAsking(null)}
          onPaid={() => done(tr('سُجّل صرف الرواتب.'))}
        />
      ) : asking?.what === 'reverse' ? (
        <ReasonDialog
          title={tr('عكس المسير')}
          path={`${path}/reverse`}
          onClose={() => setAsking(null)}
          onDone={() => done(tr('عُكس المسير، ويمكنك إنشاء مسير الشهر من جديد.'))}
        >
          {tr('يُرحَّل قيد عكسي بنفس التاريخ، وتعود أقساط السلف كما كانت.')}
        </ReasonDialog>
      ) : asking?.what === 'unpay' ? (
        <ReasonDialog
          title={tr('عكس الصرف')}
          path={`/v1/payroll/payments/${asking.id}/reverse`}
          onClose={() => setAsking(null)}
          onDone={() => done(tr('عُكس الصرف.'))}
        >
          {tr('يُرحَّل قيد عكسي بقيمة {amount}، وتعود هذه الرواتب مستحقة.', {
            amount: money(asking.amount),
          })}
        </ReasonDialog>
      ) : null}
    </>
  );
}
