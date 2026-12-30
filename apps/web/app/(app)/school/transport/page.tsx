'use client';

import Link from 'next/link';
import { useState } from 'react';
import { SCHOOL, type GroupRow, type Options } from '../../../../components/school/data';
import { GroupDialog } from '../../../../components/school/dialogs';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../lib/messages/school';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

/** The school bus routes; a route's page holds its riders, their fees and the driver's list. */
export default function TransportPage() {
  const { access } = useSession();
  const manage = access.subscription.writable && can(access, 'school.students.manage');
  const money = ['school.fees.view', 'school.enroll', 'school.students.manage'].some((p) =>
    can(access, p),
  );
  const [open, setOpen] = useState(false);
  const data = useLoad(
    async () => ({
      routes: await api<GroupRow[]>(`${SCHOOL}/groups?kind=bus`),
      options: manage ? await api<Options>(`${SCHOOL}/options`) : null,
    }),
    '',
    SCHOOL_ERRORS,
  );
  return (
    <>
      <div className="t-ph">
        <h1>{tr('النقل المدرسي')}</h1>
        {manage ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setOpen(true)}
          >
            {tr('خط جديد')}
          </button>
        ) : null}
      </div>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : data.data.routes.length === 0 ? (
        <Empty title={tr('لا توجد خطوط بعد')} icon="info" />
      ) : (
        <section className="t-panel t-panel-b">
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('الخط')}</th>
                  <th>{tr('السائق')}</th>
                  <th>{tr('المشتركون')}</th>
                  {money ? <th>{tr('الرسوم')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {data.data.routes.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('الخط')} className="c-title">
                      <Link href={`/school/groups/${r.id}`}>{r.name}</Link>{' '}
                      {r.plate ? <span>{r.plate}</span> : null}{' '}
                      {!r.isActive ? <span className="t-badge">{tr('متوقف')}</span> : null}
                    </td>
                    <td data-label={tr('السائق')}>
                      {r.teacher}{' '}
                      {r.driverPhone ? (
                        <a href={`tel:${r.driverPhone}`} dir="ltr">
                          {r.driverPhone}
                        </a>
                      ) : null}
                    </td>
                    <td data-label={tr('المشتركون')} className="t-num">
                      {r.students}
                      {r.capacity ? ` / ${r.capacity}` : ''}
                    </td>
                    {money && r.fee !== null ? (
                      <td data-label={tr('الرسوم')} className="t-num">
                        {formatAmount(r.fee)}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {open && data.data?.options ? (
        <GroupDialog
          bus
          branches={data.data.options.branches}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
