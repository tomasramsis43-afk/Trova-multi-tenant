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
import { tr, nameOf } from '../../../../lib/i18n';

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
  const names = new Map(branches.data?.map((b) => [b.id, nameOf(b)]));
  const valid = /^20\d{2}-(0[1-9]|1[0-2])$/.test(month);
  const canRun = can(access, 'fixed_assets.depreciation.run');
  const canReverse = can(access, 'fixed_assets.depreciation.reverse');

  async function run() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('/v1/fixed-assets/depreciation', { method: 'POST', body: { month } });
      setNotice(tr('رُحّل إهلاك {month}.', { month }));
      runs.reload();
    } catch (err) {
      const due =
        err instanceof ApiError && err.code === 'DEPRECIATION_GAP' && err.details.month
          ? ` ${tr('أقدم شهر مستحق: {month}.', { month: String(err.details.month) })}`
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
          <h1>{tr('الإهلاك')}</h1>
          <p className="t-muted">{tr('قيد شهري واحد لكل فرع، ويُشغَّل بترتيب الأشهر.')}</p>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      <Schedule canChange={canRun} />
      <section className="t-panel">
        {canRun ? (
          <div className="t-panel-b t-row">
            <Field
              label={tr('الشهر')}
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
              {tr('تشغيل الإهلاك')}
            </button>
          </div>
        ) : null}
        {!runs.data ? (
          <Pending error={runs.error} retry={runs.reload} />
        ) : runs.data.length === 0 ? (
          <Empty title={tr('لم يُرحَّل إهلاك بعد')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الشهر')}</th>
                  <th>{tr('الفرع')}</th>
                  <th>{tr('القيد')}</th>
                  <th className="n">{tr('الإجمالي')}</th>
                  <th>{tr('الحالة')}</th>
                  {canReverse ? <th aria-label={tr('إجراءات')} /> : null}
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
                          <span className="t-badge is-warn">{tr('معكوس')}</span>{' '}
                          <span className="t-num">{r.reversalNumber}</span>{' '}
                          <span className="t-muted">{r.reversalReason}</span>
                        </>
                      ) : (
                        <span className="t-badge is-ok">
                          {r.scheduled ? tr('تلقائي') : tr('مرحّل')}
                        </span>
                      )}
                    </td>
                    {canReverse ? (
                      <td className="n">
                        {r.reversedAt ? null : (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-label={tr('عكس إهلاك {month}', { month: r.month })}
                            onClick={() => {
                              setNotice(null);
                              setError(null);
                              setReversing(r);
                            }}
                          >
                            {tr('عكس')}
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
          title={tr('تشغيل الإهلاك')}
          confirm={tr('تأكيد التشغيل')}
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => void run()}
        >
          {tr('سيُرحَّل قيد إهلاك شهر {month}. يمكن عكسه من هذه الشاشة ما دامت الفترة مفتوحة.', {
            month,
          })}
        </ConfirmDialog>
      ) : null}
      {reversing ? (
        <ReverseDialog
          title={tr('عكس إهلاك {month}', { month: reversing.month })}
          path={`/v1/fixed-assets/depreciation/${reversing.id}/reverse`}
          onClose={() => setReversing(null)}
          onDone={() => {
            setNotice(
              tr('عُكس إهلاك {month}. يمكنك الآن تشغيله من جديد.', { month: reversing.month }),
            );
            setReversing(null);
            runs.reload();
          }}
        >
          {tr('يُرحَّل قيد عكسي بنفس التاريخ بقيمة {amount}، ويعود الشهر مستحقًا على أصول هذا الفرع.', {
            amount: money(reversing.total, currency),
          })}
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
          title={tr('توقف الإهلاك التلقائي: {error} تُعاد المحاولة يوميًا.', {
            error: errorText(new ApiError(409, s.lastError, {}), ASSETS_ERRORS),
          })}
        />
      ) : null}
      <div className="t-panel-b t-row">
        <div>
          <b>{tr('الإهلاك التلقائي')}</b>{' '}
          <span className={`t-badge ${s.enabled ? 'is-ok' : ''}`}>
            {s.enabled ? tr('مفعّل') : tr('متوقف')}
          </span>
          <p className="t-muted">
            {s.enabled
              ? `${tr('يُرحَّل إهلاك كل شهر بعد انتهائه.')}${
                  s.lastMonth ? ` ${tr('اكتمل حتى {month}.', { month: s.lastMonth })}` : ''
                }`
              : tr('فعّله ليُرحَّل إهلاك كل شهر بعد انتهائه دون تدخل.')}
          </p>
        </div>
        {canChange ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            disabled={busy}
            onClick={() => (s.enabled ? void turn(false) : setAsking(true))}
          >
            {s.enabled ? tr('إيقاف التلقائي') : tr('تشغيل تلقائي')}
          </button>
        ) : null}
      </div>
      {asking ? (
        <ConfirmDialog
          title={tr('تشغيل الإهلاك تلقائيًا')}
          confirm={tr('تفعيل')}
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => void turn(true)}
        >
          {tr(
            'ستُرحَّل خلال دقائق قيود كل الأشهر المنتهية المستحقة حتى الآن، ثم إهلاك كل شهر بعد انتهائه. يصلك إشعار بكل ترحيل.',
          )}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
