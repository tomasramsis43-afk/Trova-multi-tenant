'use client';

import { isZero } from '@trova/money';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  monthOk,
  monthText,
  RUN_STATUS,
  RUNS,
  runTitle,
  skippedText,
  useBranches,
  useMay,
  useSave,
  type PayrollSettings,
  type RunRow,
  type Skipped,
} from '../../../components/hr/data';
import { Pending, StatusBadge, useLoad } from '../../../components/purchases/common';
import { useMoney } from '../../../components/sales/common';
import { Alert, Empty, Field, SelectField } from '../../../components/ui';
import { api } from '../../../lib/api';
import { today } from '../../../lib/ledger';
import { PAYROLL_WORDING } from '../../../lib/messages/hr';
import { tr } from '../../../lib/i18n';

export default function PayrollPage() {
  const router = useRouter();
  const may = useMay();
  const { money } = useMoney();
  const { branches, branchName } = useBranches();
  const runs = useLoad(() => api<RunRow[]>(RUNS), '', PAYROLL_WORDING);
  const settings = useLoad(() => api<PayrollSettings>('/v1/payroll/settings'), '', PAYROLL_WORDING);
  const [month, setMonth] = useState(today().slice(0, 7));
  const [branch, setBranch] = useState('');
  const [made, setMade] = useState<{ id: string; skipped: Skipped[] } | null>(null);
  const { busy, error, save } = useSave();
  const branchId = branch || (branches[0]?.id ?? '');
  const several = branches.length > 1;

  const create = () =>
    void save(async () => {
      const r = await api<{ id: string; skipped: Skipped[] }>(RUNS, {
        method: 'POST',
        body: { branchId, month },
      });
      // Whoever was left out has to be read before moving on.
      if (r.skipped.length === 0) return router.push(`/payroll/runs/${r.id}`);
      setMade(r);
      runs.reload();
    });

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('مسيرات الرواتب')}</h1>
          <p className="t-muted">{tr('مسير لكل فرع كل شهر، تراجعه ثم ترحّله للمحاسبة ثم تصرفه.')}</p>
        </div>
        <div className="t-row t-push">
          <Link href="/payroll/employees" className="t-btn t-btn-secondary">
            {tr('الأجور والسلف')}
          </Link>
        </div>
      </div>
      {settings.data && !settings.data.saved ? (
        <Alert tone="warn" title={tr('أكّد حسابات الرواتب قبل أول ترحيل.')}>
          {may('payroll.settings.manage') ? (
            <Link href="/payroll/settings">{tr('افتح حسابات الرواتب')}</Link>
          ) : (
            tr('يؤكدها من له صلاحية إعدادات الرواتب.')
          )}
        </Alert>
      ) : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      {made ? (
        <Alert tone="warn" title={tr('أُنشئ المسير بدون هؤلاء الموظفين.')}>
          {skippedText(made.skipped)}{' '}
          <Link href={`/payroll/runs/${made.id}`}>{tr('افتح المسير')}</Link>
        </Alert>
      ) : null}
      <section className="t-panel">
        {may('payroll.runs.manage') ? (
          <div className="t-panel-b t-row" style={{ alignItems: 'flex-end' }}>
            <Field
              label={tr('الشهر')}
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
            />
            {several ? (
              <SelectField
                label={tr('الفرع')}
                value={branchId}
                onChange={(e) => setBranch(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nameAr}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || !branchId || !monthOk(month)}
              onClick={create}
            >
              {tr('إنشاء مسير الشهر')}
            </button>
          </div>
        ) : null}
        {!runs.data ? (
          <Pending error={runs.error} retry={runs.reload} />
        ) : runs.data.length === 0 ? (
          <Empty title={tr('لا توجد مسيرات بعد')} icon="info">
            {tr('حدد راتب كل موظف من «الأجور والسلف»، ثم أنشئ مسير الشهر.')}
          </Empty>
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('المسير')}</th>
                  <th>{tr('الشهر')}</th>
                  {several ? <th>{tr('الفرع')}</th> : null}
                  <th className="n">{tr('الموظفون')}</th>
                  <th className="n">{tr('الصافي')}</th>
                  <th className="n">{tr('التكلفة على الشركة')}</th>
                  <th>{tr('الحالة')}</th>
                  <th>{tr('الصرف')}</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/payroll/runs/${r.id}`}>{runTitle(r, r.employee)}</Link>{' '}
                      <span className="t-num t-muted" style={{ whiteSpace: 'nowrap' }}>
                        {r.number ?? ''}
                      </span>
                    </td>
                    <td className="t-num">{monthText(r.month)}</td>
                    {several ? <td>{branchName(r.branchId)}</td> : null}
                    <td className="n t-num">{r.people}</td>
                    <td className="n t-num">{money(r.net)}</td>
                    <td className="n t-num">{money(r.cost)}</td>
                    <td>
                      <StatusBadge status={r.status} of={RUN_STATUS} />
                    </td>
                    <td>
                      {r.status !== 'posted' ? null : isZero(r.unpaid) ? (
                        <span className="t-badge is-ok">{tr('صُرف')}</span>
                      ) : (
                        <span className="t-badge is-warn">
                          {tr('متبقي {amount}', { amount: money(r.unpaid) })}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
