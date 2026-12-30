'use client';

import { useState } from 'react';
import { Pending, useLoad } from '../../../../components/purchases/common';
import {
  RE,
  type Options,
  type Property,
  type UnitRequest,
} from '../../../../components/real-estate/data';
import { CloseRequestDialog, RequestDialog } from '../../../../components/real-estate/requests';
import { useSave } from '../../../../components/real-estate/dialogs';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../../lib/messages/real-estate';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const STATUSES = { open: 'المفتوحة', done: 'المنجزة', cancelled: 'الملغاة' } as const;

export default function RequestsPage() {
  const { access } = useSession();
  const manage = access.subscription.writable && can(access, 'realestate.leases.manage');
  const [status, setStatus] = useState<keyof typeof STATUSES>('open');
  const [open, setOpen] = useState<'new' | UnitRequest | null>(null);
  const list = useLoad(
    () => api<UnitRequest[]>(`${RE}/requests?status=${status}`),
    status,
    REAL_ESTATE_ERRORS,
  );
  const form = useLoad(
    async () =>
      manage
        ? {
            options: await api<Options>(`${RE}/options`),
            accounts: await api<{ id: string; code: string; nameAr: string }[]>(
              `${RE}/requests/accounts`,
            ),
            properties: can(access, 'realestate.properties.view')
              ? await api<Property[]>(`${RE}/properties`)
              : [],
          }
        : null,
    String(manage),
    REAL_ESTATE_ERRORS,
  );
  const act = useSave(() => list.reload());
  const saved = () => {
    setOpen(null);
    list.reload();
  };

  return (
    <>
      <div className="t-ph">
        <h1>{tr('طلبات الصيانة')}</h1>
        <div className="t-row t-push">
          {manage && form.data?.properties.length ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen('new')}>
              {tr('طلب جديد')}
            </button>
          ) : null}
        </div>
      </div>
      <div className="t-row" role="group" aria-label={tr('الحالة')}>
        {(Object.keys(STATUSES) as (keyof typeof STATUSES)[]).map((s) => (
          <button
            type="button"
            key={s}
            className={`t-btn t-btn-sm ${status === s ? 't-btn-secondary' : 't-btn-ghost'}`}
            aria-pressed={status === s}
            onClick={() => setStatus(s)}
          >
            {tr(STATUSES[s])}
          </button>
        ))}
      </div>
      {(act.error ?? form.error) ? <Alert tone="bad" title={(act.error ?? form.error)!} /> : null}
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : list.data.length === 0 ? (
        <Empty title={tr('لا توجد طلبات هنا')} />
      ) : (
        <section className="t-panel">
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('الطلب')}</th>
                  <th>{tr('الوحدة')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('التكلفة')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.data.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('الطلب')} className="c-title">
                      {r.title}
                      {r.details ? <div className="t-muted">{r.details}</div> : null}
                      {r.fromTenant ? <div className="t-muted">{tr('من المستأجر')}</div> : null}
                    </td>
                    <td data-label={tr('الوحدة')}>
                      {r.property} - {r.unit}
                      {r.tenant ? <div className="t-muted">{r.tenant}</div> : null}
                    </td>
                    <td data-label={tr('التاريخ')} className="t-num">
                      {formatDate(r.reportedOn)}
                      {r.closedOn ? (
                        <div className="t-muted">
                          {tr('أُنجز {date}', { date: formatDate(r.closedOn) })}
                        </div>
                      ) : null}
                    </td>
                    <td data-label={tr('التكلفة')} className="t-num">
                      {r.cost ? formatAmount(r.cost) : ''}
                      {r.recharged ? <div className="t-muted">{tr('حُمّل على المستأجر')}</div> : null}
                    </td>
                    <td>
                      {manage && r.status === 'open' && form.data ? (
                        <>
                          <button
                            type="button"
                            className="t-btn t-btn-secondary t-btn-sm"
                            onClick={() => setOpen(r)}
                          >
                            {tr('إنجاز')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            disabled={act.busy}
                            onClick={() =>
                              void act.save(() =>
                                api(`${RE}/requests/${r.id}/cancel`, { method: 'POST' }),
                              )
                            }
                          >
                            {tr('إلغاء الطلب')}
                          </button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {open === 'new' && form.data ? (
        <RequestDialog
          properties={form.data.properties}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {open && open !== 'new' && form.data ? (
        <CloseRequestDialog
          request={open}
          options={form.data.options}
          expenseAccounts={form.data.accounts}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
    </>
  );
}
