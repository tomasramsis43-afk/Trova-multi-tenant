'use client';

import Link from 'next/link';
import {
  FailureAlert,
  MFG,
  useMfgAccess,
  useMfgSave,
  type Schedule,
} from '../../../../components/manufacturing/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { MANUFACTURING_ERRORS } from '../../../../lib/messages/manufacturing';
import { tr } from '../../../../lib/i18n';

const hours = (minutes: number) => String(Math.round((minutes / 60) * 10) / 10);

export default function SchedulePage() {
  const { may } = useMfgAccess();
  const plan = useLoad(() => api<Schedule>(`${MFG}/schedule`), '', MANUFACTURING_ERRORS);
  const { busy, failure, save } = useMfgSave();
  const data = plan.data;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('جدولة مراكز العمل')}</h1>
          <p className="t-muted">
            {tr('توزَّع أوامر الإنتاج المفتوحة على طاقة كل مركز بترتيب تواريخها.')}
          </p>
        </div>
      </div>
      <FailureAlert failure={failure} />
      {plan.error && data ? <Alert tone="bad" title={plan.error} /> : null}
      {!data ? (
        <Pending error={plan.error} retry={plan.reload} />
      ) : (
        <>
          <section className="t-panel" aria-label={tr('حمل مراكز العمل')}>
            <div className="t-panel-h">
              <h2>{tr('حمل مراكز العمل')}</h2>
              <span className="t-muted t-push">{tr('بالساعات: المشغول من المتاح')}</span>
            </div>
            {data.centres.length === 0 ? (
              <Empty title={tr('لا توجد مراكز عمل')} />
            ) : (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>{tr('مركز العمل')}</th>
                      {data.dates.map((d) => (
                        <th key={d} className="n">
                          {formatDate(d)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.centres.map((c) => (
                      <tr key={c.id}>
                        <td style={{ minWidth: 150 }}>
                          {c.name}
                          {c.machine ? <div className="t-muted">{c.machine.name}</div> : null}
                        </td>
                        {c.days.map((d) => (
                          <td key={d.date} className="n t-num">
                            {!d.working ? (
                              <span className="t-muted">{tr('عطلة')}</span>
                            ) : d.capacity === null ? (
                              hours(d.load)
                            ) : (
                              <span
                                className={
                                  d.capacity > 0 && d.load >= d.capacity
                                    ? 't-badge is-warn'
                                    : undefined
                                }
                              >
                                {`${hours(d.load)}/${hours(d.capacity)}`}
                              </span>
                            )}
                            {d.stopped ? (
                              <div className="t-badge is-bad">{tr('الماكينة متوقفة')}</div>
                            ) : null}
                            {d.service ? (
                              <div className="t-badge is-info" title={d.service}>
                                {tr('صيانة دورية')}
                              </div>
                            ) : null}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className="t-panel" aria-label={tr('مواعيد الأوامر')}>
            <div className="t-panel-h">
              <h2>{tr('مواعيد الأوامر')}</h2>
            </div>
            {data.orders.length === 0 ? (
              <Empty title={tr('لا توجد أوامر مفتوحة لها خطوات تشغيل')} />
            ) : (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>{tr('الأمر')}</th>
                      <th>{tr('المنتج')}</th>
                      <th>{tr('الموعد المخطط')}</th>
                      <th>{tr('البدء المتاح')}</th>
                      <th>{tr('الانتهاء المتوقع')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.orders.map((o) => (
                      <tr key={o.id}>
                        <td>
                          <Link href={`/manufacturing/orders/${o.id}`}>{o.number}</Link>
                        </td>
                        <td>{o.product}</td>
                        <td className="t-num">{formatDate(o.plannedDate)}</td>
                        <td className="t-num">{o.start ? formatDate(o.start) : ''}</td>
                        <td className="t-num">{o.finish ? formatDate(o.finish) : ''}</td>
                        <td>
                          {!o.finish ? (
                            <span className="t-badge is-bad">{tr('لا توجد طاقة كافية')}</span>
                          ) : o.late ? (
                            <span className="t-badge is-warn">{tr('متأخر عن موعده')}</span>
                          ) : null}
                          {o.late && o.start && o.status === 'planned' && may('orders.manage') ? (
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              disabled={busy}
                              onClick={() =>
                                void save(async () => {
                                  await api(`${MFG}/orders/${o.id}`, {
                                    method: 'PATCH',
                                    body: { plannedDate: o.start },
                                  });
                                  plan.reload();
                                })
                              }
                            >
                              {tr('نقل الموعد')}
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
        </>
      )}
    </>
  );
}
