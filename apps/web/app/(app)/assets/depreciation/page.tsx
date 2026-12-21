'use client';

import { useState } from 'react';
import type { Branch } from '../../../../components/assets/types';
import { ConfirmDialog, errorText, money, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field } from '../../../../components/ui';
import { ApiError, api } from '../../../../lib/api';
import { today } from '../../../../lib/ledger';
import { ASSETS_ERRORS } from '../../../../lib/messages/assets';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface RunResult {
  month: string;
  runs: { id: string; branchId: string; total: string }[];
}

export default function DepreciationPage() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const branches = useLoad(() => api<Branch[]>('/v1/branches').catch(() => [] as Branch[]));
  const [month, setMonth] = useState(today().slice(0, 7));
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<RunResult[]>([]);
  const names = new Map(branches.data?.map((b) => [b.id, b.nameAr]));
  const valid = /^20\d{2}-(0[1-9]|1[0-2])$/.test(month);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<RunResult>('/v1/fixed-assets/depreciation', {
        method: 'POST',
        body: { month },
      });
      setDone((d) => [r, ...d]);
    } catch (err) {
      const due =
        err instanceof ApiError && err.code === 'DEPRECIATION_GAP' && err.details.month
          ? ` أقدم شهر مستحق: ${String(err.details.month)}.`
          : '';
      setError(errorText(err, ASSETS_ERRORS) + due);
    }
    setBusy(false);
    setAsking(false);
  }

  if (!can(access, 'fixed_assets.depreciation.run')) {
    return <Alert tone="bad" title="ليست لديك صلاحية تشغيل الإهلاك." />;
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>الإهلاك</h1>
          <p className="t-muted">قيد شهري واحد لكل فرع، ويُشغَّل بترتيب الأشهر.</p>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-b t-row">
          <Field
            label="الشهر"
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!valid || busy}
            onClick={() => setAsking(true)}
          >
            تشغيل الإهلاك
          </button>
        </div>
        {done.length === 0 ? (
          <Empty title="لم يُشغَّل إهلاك في هذه الجلسة" icon="info">
            سجل إهلاك كل أصل يظهر في صفحة سجل الأصول.
          </Empty>
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الشهر</th>
                  <th>الفرع</th>
                  <th className="n">الإجمالي</th>
                </tr>
              </thead>
              <tbody>
                {done.flatMap((r) =>
                  r.runs.map((x) => (
                    <tr key={x.id}>
                      <td className="t-num">{r.month}</td>
                      <td>{names.get(x.branchId) ?? ''}</td>
                      <td className="n t-num">{money(x.total, currency)}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {asking ? (
        <ConfirmDialog
          title="تشغيل الإهلاك"
          confirm="تأكيد التشغيل"
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => void run()}
        >
          سيُرحَّل قيد إهلاك شهر {month}، ولا يمكن التراجع عنه من هذه الشاشة.
        </ConfirmDialog>
      ) : null}
    </>
  );
}
