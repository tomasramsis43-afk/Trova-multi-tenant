'use client';

import { useState } from 'react';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { BillDialog } from '../../../../components/real-estate/bills';
import {
  BILL_KINDS,
  RE,
  type Bill,
  type Options,
  type Property,
} from '../../../../components/real-estate/data';
import { useSave } from '../../../../components/real-estate/dialogs';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../../lib/messages/real-estate';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function BillsPage() {
  const { access } = useSession();
  const manage = access.subscription.writable && can(access, 'realestate.leases.manage');
  const [open, setOpen] = useState(false);
  const list = useLoad(() => api<Bill[]>(`${RE}/bills`), '', REAL_ESTATE_ERRORS);
  const form = useLoad(
    async () =>
      manage && can(access, 'realestate.properties.view')
        ? {
            options: await api<Options>(`${RE}/options`),
            accounts: await api<{ id: string; code: string; nameAr: string }[]>(
              `${RE}/requests/accounts`,
            ),
            properties: await api<Property[]>(`${RE}/properties`),
          }
        : null,
    String(manage),
    REAL_ESTATE_ERRORS,
  );
  const act = useSave(() => list.reload());

  return (
    <>
      <div className="t-ph">
        <h1>{tr('المرافق والخدمات')}</h1>
        <div className="t-row t-push">
          {manage && form.data?.properties.length ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen(true)}>
              {tr('فاتورة جديدة')}
            </button>
          ) : null}
        </div>
      </div>
      <p className="t-muted">{tr('تُضاف حصة كل مستأجر على عقده، وتظهر مع أقساطه للتحصيل.')}</p>
      {(act.error ?? form.error) ? <Alert tone="bad" title={(act.error ?? form.error)!} /> : null}
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : list.data.length === 0 ? (
        <Empty title={tr('لا توجد فواتير مسجلة')} />
      ) : (
        <section className="t-panel">
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('الفاتورة')}</th>
                  <th>{tr('العقار')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('المبلغ')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.data.map((b) => (
                  <tr key={b.id}>
                    <td data-label={tr('الفاتورة')} className="c-title">
                      {tr(BILL_KINDS[b.kind])}
                      {b.note ? <div className="t-muted">{b.note}</div> : null}
                      {b.cancelled ? <div className="t-muted">{tr('ملغاة')}</div> : null}
                    </td>
                    <td data-label={tr('العقار')}>
                      {b.property}
                      <details>
                        <summary>{tr('توزيع الحصص')}</summary>
                        <ul>
                          {b.shares.map((s) => (
                            <li key={s.unit}>
                              {s.unit} — {s.tenant ?? tr('لا تُحمَّل على أحد')}:{' '}
                              <span className="t-num">{formatAmount(s.amount)}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    </td>
                    <td data-label={tr('التاريخ')} className="t-num">
                      {formatDate(b.date)}
                      <div className="t-muted">
                        {tr('تستحق {date}', { date: formatDate(b.dueDate) })}
                      </div>
                    </td>
                    <td data-label={tr('المبلغ')} className="t-num">
                      {formatAmount(b.total)}
                      {b.paid === 'owner' ? (
                        <div className="t-muted">{tr('خُصمت من المالك')}</div>
                      ) : b.paid === 'company' ? (
                        <div className="t-muted">{tr('سُجلت مصروفًا')}</div>
                      ) : null}
                    </td>
                    <td>
                      {manage &&
                      !b.cancelled &&
                      (b.paid !== 'owner' || can(access, 'realestate.payouts')) ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={act.busy}
                          onClick={() => {
                            const warn =
                              b.paid === 'company'
                                ? tr(
                                    'تُلغى حصص المستأجرين. يبقى قيد المصروف، ويُعكس من «قيود اليومية».',
                                  )
                                : tr('تُلغى حصص المستأجرين من عقودهم.');
                            if (window.confirm(warn)) {
                              void act.save(() =>
                                api(`${RE}/bills/${b.id}/cancel`, { method: 'POST' }),
                              );
                            }
                          }}
                        >
                          {tr('إلغاء الفاتورة')}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {open && form.data ? (
        <BillDialog
          properties={form.data.properties}
          options={form.data.options}
          expenseAccounts={form.data.accounts}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}
