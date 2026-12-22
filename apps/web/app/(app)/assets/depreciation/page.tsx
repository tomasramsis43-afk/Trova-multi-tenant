'use client';

import { useState } from 'react';
import { ReverseDialog } from '../../../../components/assets/reverse-dialog';
import type {
  Branch,
  DepreciationRun,
  DepreciationSchedule,
} from '../../../../components/assets/types';
import {
  ConfirmDialog,
  Pending,
  errorText,
  money,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Empty, Field } from '../../../../components/ui';
import { ApiError, api } from '../../../../lib/api';
import { today } from '../../../../lib/ledger';
import { ASSETS_ERRORS } from '../../../../lib/messages/assets';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function DepreciationPage() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const branches = useLoad(() => api<Branch[]>('/v1/branches').catch(() => [] as Branch[]));
  const runs = useLoad(
    () => api<DepreciationRun[]>('/v1/fixed-assets/depreciation'),
    '',
    ASSETS_ERRORS,
  );
  const [month, setMonth] = useState(today().slice(0, 7));
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reversing, setReversing] = useState<DepreciationRun | null>(null);
  const names = new Map(branches.data?.map((b) => [b.id, b.nameAr]));
  const valid = /^20\d{2}-(0[1-9]|1[0-2])$/.test(month);
  const canRun = can(access, 'fixed_assets.depreciation.run');
  const canReverse = can(access, 'fixed_assets.depreciation.reverse');

  async function run() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('/v1/fixed-assets/depreciation', { method: 'POST', body: { month } });
      setNotice(`رُحّل إهلاك ${month}.`);
      runs.reload();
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

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>الإهلاك</h1>
          <p className="t-muted">قيد شهري واحد لكل فرع، ويُشغَّل بترتيب الأشهر.</p>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      <Schedule canChange={canRun} />
      <section className="t-panel">
        {canRun ? (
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
        ) : null}
        {!runs.data ? (
          <Pending error={runs.error} retry={runs.reload} />
        ) : runs.data.length === 0 ? (
          <Empty title="لم يُرحَّل إهلاك بعد" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الشهر</th>
                  <th>الفرع</th>
                  <th>القيد</th>
                  <th className="n">الإجمالي</th>
                  <th>الحالة</th>
                  {canReverse ? <th aria-label="إجراءات" /> : null}
                </tr>
              </thead>
              <tbody>
                {runs.data.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">{r.month}</td>
                    <td>{names.get(r.branchId) ?? ''}</td>
                    <td className="t-num">{r.journalNumber}</td>
                    <td className="n t-num">{money(r.total, currency)}</td>
                    <td>
                      {r.reversedAt ? (
                        <>
                          <span className="t-badge is-warn">معكوس</span>{' '}
                          <span className="t-num">{r.reversalNumber}</span>{' '}
                          <span className="t-muted">{r.reversalReason}</span>
                        </>
                      ) : (
                        <span className="t-badge is-ok">{r.scheduled ? 'تلقائي' : 'مرحّل'}</span>
                      )}
                    </td>
                    {canReverse ? (
                      <td className="n">
                        {r.reversedAt ? null : (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-label={`عكس إهلاك ${r.month}`}
                            onClick={() => {
                              setNotice(null);
                              setError(null);
                              setReversing(r);
                            }}
                          >
                            عكس
                          </button>
                        )}
                      </td>
                    ) : null}
                  </tr>
                ))}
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
          سيُرحَّل قيد إهلاك شهر {month}. يمكن عكسه من هذه الشاشة ما دامت الفترة مفتوحة.
        </ConfirmDialog>
      ) : null}
      {reversing ? (
        <ReverseDialog
          title={`عكس إهلاك ${reversing.month}`}
          path={`/v1/fixed-assets/depreciation/${reversing.id}/reverse`}
          onClose={() => setReversing(null)}
          onDone={() => {
            setNotice(`عُكس إهلاك ${reversing.month}. يمكنك الآن تشغيله من جديد.`);
            setReversing(null);
            runs.reload();
          }}
        >
          يُرحَّل قيد عكسي بنفس التاريخ بقيمة {money(reversing.total, currency)}، ويعود الشهر مستحقًا
          على أصول هذا الفرع.
        </ReverseDialog>
      ) : null}
    </>
  );
}

function Schedule({ canChange }: { canChange: boolean }) {
  const loaded = useLoad(
    () => api<DepreciationSchedule>('/v1/fixed-assets/depreciation/schedule'),
    '',
    ASSETS_ERRORS,
  );
  const [saved, setSaved] = useState<DepreciationSchedule | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = saved ?? loaded.data;

  async function turn(enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      setSaved(
        await api<DepreciationSchedule>('/v1/fixed-assets/depreciation/schedule', {
          method: 'PUT',
          body: { enabled },
        }),
      );
    } catch (err) {
      setError(errorText(err, ASSETS_ERRORS));
    }
    setBusy(false);
    setAsking(false);
  }

  if (!s) return loaded.error ? <Alert tone="bad" title={loaded.error} /> : null;
  return (
    <section className="t-panel">
      {error ? <Alert tone="bad" title={error} /> : null}
      {s.enabled && s.lastError ? (
        <Alert
          tone="bad"
          title={`توقف الإهلاك التلقائي: ${errorText(new ApiError(409, s.lastError, {}), ASSETS_ERRORS)} تُعاد المحاولة يوميًا.`}
        />
      ) : null}
      <div className="t-panel-b t-row">
        <div>
          <b>الإهلاك التلقائي</b>{' '}
          <span className={`t-badge ${s.enabled ? 'is-ok' : ''}`}>
            {s.enabled ? 'مفعّل' : 'متوقف'}
          </span>
          <p className="t-muted">
            {s.enabled
              ? `يُرحَّل إهلاك كل شهر بعد انتهائه.${s.lastMonth ? ` اكتمل حتى ${s.lastMonth}.` : ''}`
              : 'فعّله ليُرحَّل إهلاك كل شهر بعد انتهائه دون تدخل.'}
          </p>
        </div>
        {canChange ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            disabled={busy}
            onClick={() => (s.enabled ? void turn(false) : setAsking(true))}
          >
            {s.enabled ? 'إيقاف التلقائي' : 'تشغيل تلقائي'}
          </button>
        ) : null}
      </div>
      {asking ? (
        <ConfirmDialog
          title="تشغيل الإهلاك تلقائيًا"
          confirm="تفعيل"
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => void turn(true)}
        >
          ستُرحَّل خلال دقائق قيود كل الأشهر المنتهية المستحقة حتى الآن، ثم إهلاك كل شهر بعد انتهائه.
          يصلك إشعار بكل ترحيل.
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
