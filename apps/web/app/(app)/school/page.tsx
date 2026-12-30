'use client';

import Link from 'next/link';
import { useState } from 'react';
import { SCHOOL, words, type GroupRow, type Options } from '../../../components/school/data';
import { GroupDialog } from '../../../components/school/dialogs';
import { Pending, useLoad } from '../../../components/purchases/common';
import { Empty } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatAmount, formatDate } from '../../../lib/format';
import { tr } from '../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../lib/messages/school';
import { can } from '../../../lib/nav';
import { useSession } from '../../../lib/session';

export default function SchoolPage() {
  const { access } = useSession();
  const w = words(access.company.sector);
  const manage = access.subscription.writable && can(access, 'school.students.manage');
  const money = ['school.fees.view', 'school.enroll', 'school.students.manage'].some((p) =>
    can(access, p),
  );
  const [open, setOpen] = useState(false);
  const data = useLoad(
    async () => ({
      groups: await api<GroupRow[]>(`${SCHOOL}/groups?kind=class`),
      options: manage ? await api<Options>(`${SCHOOL}/options`) : null,
    }),
    '',
    SCHOOL_ERRORS,
  );

  return (
    <>
      <div className="t-ph">
        <h1>{tr(w.groups)}</h1>
        <div className="t-row t-push">
          <Link href="/school/students" className="t-btn t-btn-ghost">
            {tr(w.students)}
          </Link>
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen(true)}>
              {tr(w.newGroup)}
            </button>
          ) : null}
        </div>
      </div>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : data.data.groups.length === 0 ? (
        <Empty
          title={
            can(access, 'school.classes.view_all')
              ? tr('لا يوجد شيء هنا بعد')
              : tr('لم يُسند إليك فصل بعد. يربط مدير المدرسة حسابك من صفحة المواد والمعلمين.')
          }
          icon="info"
        />
      ) : (
        <section className="t-panel t-panel-b">
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr(w.group)}</th>
                  <th>{tr('البداية')}</th>
                  <th>{tr('العدد')}</th>
                  {money ? <th>{tr('الرسوم')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {data.data.groups.map((g) => (
                  <tr key={g.id}>
                    <td data-label={tr(w.group)} className="c-title">
                      <Link href={`/school/groups/${g.id}`}>{g.name}</Link>{' '}
                      {g.level ? <span>{g.level}</span> : null}{' '}
                      {g.teacher ? <span>{g.teacher}</span> : null}{' '}
                      {!g.isActive ? <span className="t-badge">{tr('متوقف')}</span> : null}
                    </td>
                    <td data-label={tr('البداية')} className="t-num">
                      {formatDate(g.startsOn)}
                    </td>
                    <td data-label={tr('العدد')} className="t-num">
                      {g.students}
                      {g.capacity ? ` / ${g.capacity}` : ''}
                    </td>
                    {money && g.fee !== null ? (
                      <td data-label={tr('الرسوم')} className="t-num">
                        {formatAmount(g.fee)}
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
