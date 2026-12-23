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
      return `تمت: ${t.title}`;
    });
    list.reload();
  }

  return (
    <>
      <div className="t-ph">
        <h1>مهامي</h1>
        <div className="t-row t-push">
          <Link href="/projects" className="t-btn t-btn-secondary">
            المشاريع
          </Link>
        </div>
      </div>
      <Messages error={list.error ?? error} notice={notice} />
      <section className="t-panel">
        <div className="t-panel-h">
          <Segments<Whose>
            label="لمن"
            value={whose}
            onChange={setWhose}
            options={[
              ['mine', 'مهامي'],
              ['all', 'فريقي'],
            ]}
          />
        </div>
        {!rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title="لا توجد مهام مطلوبة" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th />
                  <th>المهمة</th>
                  <th>المشروع</th>
                  <th>التسليم</th>
                  <th>الحالة</th>
                  {whose === 'all' ? <th>المكلَّف</th> : null}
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
                          aria-label={`تمت: ${t.title}`}
                          onClick={() => void done(t)}
                        >
                          تمت
                        </button>
                      ) : null}
                    </td>
                    <td style={{ minWidth: 160 }}>
                      {t.title}{' '}
                      {t.highPriority ? <span className="t-badge is-warn">عاجلة</span> : null}
                    </td>
                    <td>
                      <Link href={`/projects/${t.project.id}?tab=tasks`}>
                        <span className="t-num">{t.project.code}</span> {t.project.name}
                      </Link>
                    </td>
                    <td className="t-num">
                      {isOverdue(t.dueDate) ? (
                        <span className="t-badge is-bad">متأخرة {formatDate(t.dueDate)}</span>
                      ) : (
                        formatDate(t.dueDate)
                      )}
                    </td>
                    <td>{TASK_STATUS[t.status]}</td>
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
