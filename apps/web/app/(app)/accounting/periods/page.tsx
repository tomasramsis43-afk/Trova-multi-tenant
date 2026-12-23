'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Dialog, Empty, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDate } from '../../../../lib/format';
import { PERIOD_STATUS } from '../../../../lib/labels';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { Account, FiscalPeriod, FiscalYear } from '../../../../lib/types';
import { tr, nameOf } from '../../../../lib/i18n';

function dayAfter(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export default function PeriodsPage() {
  const { access } = useSession();
  const manage = can(access, 'accounting.periods.manage');
  const [years, setYears] = useState<FiscalYear[] | null>(null);
  const [equity, setEquity] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState<FiscalYear | null>(null);
  const [retained, setRetained] = useState('');

  const load = useCallback(async () => {
    try {
      const [y, a] = await Promise.all([
        api<FiscalYear[]>('/v1/accounting/fiscal-years'),
        api<Account[]>('/v1/accounting/accounts').catch(() => [] as Account[]),
      ]);
      setYears(y);
      setEquity(a.filter((x) => x.type === 'equity' && x.isPostable && x.isActive));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const setStatus = (p: FiscalPeriod, status: FiscalPeriod['status']) =>
    run(() => api(`/v1/accounting/periods/${p.id}`, { method: 'PATCH', body: { status } }));

  const addYear = () =>
    run(() =>
      api('/v1/accounting/fiscal-years', {
        method: 'POST',
        body: { startDate: dayAfter(years![years!.length - 1]!.endDate) },
      }),
    );

  async function closeYear() {
    if (!closing) return;
    const y = closing;
    setClosing(null);
    await run(() =>
      api(`/v1/accounting/fiscal-years/${y.id}/close`, {
        method: 'POST',
        body: { retainedEarningsAccountId: retained },
      }),
    );
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('السنوات والفترات')}</h1>
        </div>
        {manage && years && years.length > 0 ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={addYear}
              disabled={busy}
            >
              {tr('إضافة السنة التالية')}
            </button>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {!years ? (
        <Loading />
      ) : years.length === 0 ? (
        <section className="t-panel">
          <Empty title={tr('لا توجد سنوات مالية')} icon="info" />
        </section>
      ) : (
        years.map((y) => {
          const allClosed = y.periods.every((p) => p.status === 'closed');
          return (
            <section key={y.id} className="t-panel" style={{ marginBottom: 16 }}>
              <div className="t-panel-h">
                <b>{y.name}</b>
                <span className="t-muted t-num">
                  {tr('{from} إلى {to}', {
                    from: formatDate(y.startDate),
                    to: formatDate(y.endDate),
                  })}
                </span>
                {manage && allClosed ? (
                  <div className="t-row t-push">
                    <button
                      type="button"
                      className="t-btn t-btn-secondary t-btn-sm"
                      onClick={() => {
                        setRetained(equity[0]?.id ?? '');
                        setClosing(y);
                      }}
                      disabled={busy}
                    >
                      {tr('إقفال السنة')}
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>{tr('الفترة')}</th>
                      <th>{tr('من')}</th>
                      <th>{tr('إلى')}</th>
                      <th>{tr('الحالة')}</th>
                      {manage ? <th /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {y.periods.map((p) => (
                      <tr key={p.id}>
                        <td className="t-num">{p.number}</td>
                        <td className="t-num">{formatDate(p.startDate)}</td>
                        <td className="t-num">{formatDate(p.endDate)}</td>
                        <td>
                          <span className={`t-badge ${PERIOD_STATUS[p.status].tone}`}>
                            {tr(PERIOD_STATUS[p.status].text)}
                          </span>
                        </td>
                        {manage ? (
                          <td>
                            <div className="t-row">
                              {p.status !== 'open' ? (
                                <button
                                  type="button"
                                  className="t-btn t-btn-ghost t-btn-sm"
                                  disabled={busy}
                                  onClick={() => setStatus(p, 'open')}
                                >
                                  {tr('إعادة فتح')}
                                </button>
                              ) : null}
                              {p.status === 'open' ? (
                                <button
                                  type="button"
                                  className="t-btn t-btn-ghost t-btn-sm"
                                  disabled={busy}
                                  onClick={() => setStatus(p, 'soft_closed')}
                                >
                                  {tr('إقفال مؤقت')}
                                </button>
                              ) : null}
                              {p.status !== 'closed' ? (
                                <button
                                  type="button"
                                  className="t-btn t-btn-ghost t-btn-sm"
                                  disabled={busy}
                                  onClick={() => setStatus(p, 'closed')}
                                >
                                  {tr('إقفال', undefined, 'action')}
                                </button>
                              ) : null}
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })
      )}
      {closing ? (
        <Dialog
          title={tr('إقفال {name}', { name: closing.name })}
          onClose={() => setClosing(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setClosing(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={closeYear}
                disabled={!retained}
              >
                {tr('إقفال السنة')}
              </button>
            </>
          }
        >
          <SelectField
            label={tr('حساب الأرباح المبقاة')}
            value={retained}
            onChange={(e) => setRetained(e.target.value)}
          >
            {equity.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {nameOf(a)}
              </option>
            ))}
          </SelectField>
        </Dialog>
      ) : null}
    </>
  );
}
