'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  isOverdue,
  TASK_STATUS,
  TASKS,
  usePeople,
  type MyTask,
} from '../../../../components/projects/data';
import { Messages, Segments, useAction, useLoad } from '../../../../components/sales/common';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

type Whose = 'mine' | 'all';

export default function MyTasksPage() {
  const { me, access } = useSession();
  const manage = can(access, 'projects.tasks.manage');
  const { personName } = usePeople();
  const [whose, setWhose] = useState<Whose>('mine');
  const list = useLoad(
    async () => ({
      whose,
      rows: await api<MyTask[]>(`${TASKS}/mine?all=${whose === 'all'}`),
    }),
    whose,
  );
  // Overdue first; the server's order (by due date) holds within each half.
  const rows =
    list.data?.whose === whose
      ? [...list.data.rows].sort(
          (a, b) => Number(isOverdue(b.dueDate)) - Number(isOverdue(a.dueDate)),
        )
      : null;
  const { busy, error, notice, run } = useAction();

  async function done(t: MyTask) {
    await run(async () => {
      await api(`${TASKS}/${t.id}`, { method: 'PATCH', body: { status: 'done' } });
      return tr('تمت: {title}', { title: t.title });
    });
    list.reload();
  }

  return (
    <>
      <div className="t-ph">
        <h1>{tr('مهامي')}</h1>
        <div className="t-row t-push">
          <Link href="/projects" className="t-btn t-btn-secondary">
            {tr('المشاريع')}
          </Link>
        </div>
      </div>
      <Messages error={list.error ?? error} notice={notice} />
      <section className="t-panel">
        <div className="t-panel-h">
          <Segments<Whose>
            label={tr('لمن')}
            value={whose}
            onChange={setWhose}
            options={[
              ['mine', tr('مهامي')],
              ['all', tr('فريقي')],
            ]}
          />
        </div>
        {!rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title={tr('لا توجد مهام مطلوبة')} />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th />
                  <th>{tr('المهمة')}</th>
                  <th>{tr('المشروع')}</th>
                  <th>{tr('التسليم')}</th>
                  <th>{tr('الحالة')}</th>
                  {whose === 'all' ? <th>{tr('المكلَّف')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id}>
                    <td>
                      {manage || t.assigneeId === me.user.id ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          aria-label={tr('تمت: {title}', { title: t.title })}
                          onClick={() => void done(t)}
                        >
                          {tr('تمت')}
                        </button>
                      ) : null}
                    </td>
                    <td style={{ minWidth: 160 }}>
                      {t.title}{' '}
                      {t.highPriority ? (
                        <span className="t-badge is-warn">{tr('عاجلة')}</span>
                      ) : null}
                    </td>
                    <td>
                      <Link href={`/projects/${t.project.id}?tab=tasks`}>
                        <span className="t-num">{t.project.code}</span> {t.project.name}
                      </Link>
                    </td>
                    <td className="t-num">
                      {isOverdue(t.dueDate) ? (
                        <span className="t-badge is-bad">
                          {tr('متأخرة {date}', { date: formatDate(t.dueDate) })}
                        </span>
                      ) : (
                        formatDate(t.dueDate)
                      )}
                    </td>
                    <td>{tr(TASK_STATUS[t.status])}</td>
                    {whose === 'all' ? <td>{personName(t.assigneeId)}</td> : null}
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
