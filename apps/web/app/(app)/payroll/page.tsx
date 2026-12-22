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
          <h1>مسيرات الرواتب</h1>
          <p className="t-muted">مسير لكل فرع كل شهر، تراجعه ثم ترحّله للمحاسبة ثم تصرفه.</p>
        </div>
        <div className="t-row t-push">
          <Link href="/payroll/employees" className="t-btn t-btn-secondary">
            الأجور والسلف
          </Link>
        </div>
      </div>
      {settings.data && !settings.data.saved ? (
        <Alert tone="warn" title="أكّد حسابات الرواتب قبل أول ترحيل.">
          {may('payroll.settings.manage') ? (
            <Link href="/payroll/settings">افتح حسابات الرواتب</Link>
          ) : (
            'يؤكدها من له صلاحية إعدادات الرواتب.'
          )}
        </Alert>
      ) : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      {made ? (
        <Alert tone="warn" title="أُنشئ المسير بدون هؤلاء الموظفين.">
          {skippedText(made.skipped)} <Link href={`/payroll/runs/${made.id}`}>افتح المسير</Link>
        </Alert>
      ) : null}
      <section className="t-panel">
        {may('payroll.runs.manage') ? (
          <div className="t-panel-b t-row" style={{ alignItems: 'flex-end' }}>
            <Field
              label="الشهر"
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
            />
            {several ? (
              <SelectField
                label="الفرع"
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
              إنشاء مسير الشهر
            </button>
          </div>
        ) : null}
        {!runs.data ? (
          <Pending error={runs.error} retry={runs.reload} />
        ) : runs.data.length === 0 ? (
          <Empty title="لا توجد مسيرات بعد" icon="info">
            حدد راتب كل موظف من «الأجور والسلف»، ثم أنشئ مسير الشهر.
          </Empty>
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>المسير</th>
                  <th>الشهر</th>
                  {several ? <th>الفرع</th> : null}
                  <th className="n">الموظفون</th>
                  <th className="n">الصافي</th>
                  <th className="n">التكلفة على الشركة</th>
                  <th>الحالة</th>
                  <th>الصرف</th>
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
                        <span className="t-badge is-ok">صُرف</span>
                      ) : (
                        <span className="t-badge is-warn">متبقي {money(r.unpaid)}</span>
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
