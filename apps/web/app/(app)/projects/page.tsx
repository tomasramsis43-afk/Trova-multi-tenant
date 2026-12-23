'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  hoursText,
  isOverdue,
  PROJECT_STATUS,
  PROJECTS,
  usePeople,
  type ProjectRow,
} from '../../../components/projects/data';
import { TaskProgress } from '../../../components/projects/progress';
import { ProjectDialog } from '../../../components/projects/project-dialog';
import { Messages, Segments, useLoad, useMoney } from '../../../components/sales/common';
import { Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate } from '../../../lib/format';
import { can } from '../../../lib/nav';
import { useSession } from '../../../lib/session';

/** Without a status the server answers the running ones: active and on hold. */
type Shown = '' | 'done' | 'cancelled';

export default function ProjectsPage() {
  const { access } = useSession();
  const router = useRouter();
  const { money } = useMoney();
  const { personName } = usePeople();
  const manage = can(access, 'projects.projects.manage');
  const [status, setStatus] = useState<Shown>('');
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (mine) params.set('mine', 'true');
  if (search) params.set('q', search);
  const query = params.toString();
  const list = useLoad(
    async () => ({
      query,
      rows: await api<ProjectRow[]>(query ? `${PROJECTS}?${query}` : PROJECTS),
    }),
    query,
  );
  const [creating, setCreating] = useState(false);
  const rows = list.data?.query === query ? list.data.rows : null;
  const finance = rows?.some((r) => r.finance) ?? false;

  return (
    <>
      <div className="t-ph">
        <h1>المشاريع</h1>
        <div className="t-row t-push">
          <Link href="/projects/tasks" className="t-btn t-btn-secondary">
            مهامي
          </Link>
          <Link href="/projects/time" className="t-btn t-btn-secondary">
            ساعات العمل
          </Link>
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setCreating(true)}>
              مشروع جديد
            </button>
          ) : null}
        </div>
      </div>
      <Messages error={list.error} />
      <div className="t-row">
        <Segments<Shown>
          label="الحالة"
          value={status}
          onChange={setStatus}
          options={[
            ['', 'الجارية'],
            ['done', 'المنتهية'],
            ['cancelled', 'الملغاة'],
          ]}
        />
        <label className="t-check">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          مشاريعي
        </label>
        <input
          className="t-input"
          style={{ flex: '1 1 200px', width: 'auto', maxWidth: 360 }}
          type="search"
          aria-label="بحث"
          placeholder="بحث بالرمز أو الاسم"
          maxLength={100}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {!rows ? (
        list.error ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          {rows.length === 0 ? (
            search || mine || status ? (
              <Empty title="لا توجد مشاريع مطابقة" icon="info" />
            ) : (
              <Empty title="لا توجد مشاريع بعد" icon="info">
                {manage
                  ? 'أنشئ مشروعًا لتتابع مهامه وساعاته وإيراده وتكلفته.'
                  : 'ستظهر هنا المشاريع عند إنشائها.'}
              </Empty>
            )
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>المشروع</th>
                    <th>العميل</th>
                    <th>المدير</th>
                    <th>الإنجاز</th>
                    <th>التسليم</th>
                    <th className="n">الساعات</th>
                    {finance ? (
                      <>
                        <th className="n">الإيراد</th>
                        <th className="n">التكلفة</th>
                        <th className="n">الربح</th>
                      </>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td style={{ minWidth: 180 }}>
                        <Link href={`/projects/${r.id}`}>
                          <span className="t-num">{r.code}</span> {r.name}
                        </Link>{' '}
                        {r.status === 'on_hold' ? (
                          <span className={`t-badge ${PROJECT_STATUS.on_hold.tone}`}>
                            {PROJECT_STATUS.on_hold.text}
                          </span>
                        ) : null}
                      </td>
                      <td>{r.customer?.nameAr ?? ''}</td>
                      <td>{r.managerId ? personName(r.managerId) : ''}</td>
                      <td>
                        <TaskProgress done={r.tasks.done} total={r.tasks.total} />
                        {r.tasks.overdue ? (
                          <span className="t-badge is-bad">متأخرة: {r.tasks.overdue}</span>
                        ) : null}
                      </td>
                      <td className="t-num">
                        {r.status !== 'done' && r.status !== 'cancelled' && isOverdue(r.dueDate) ? (
                          <span className="t-badge is-bad">{formatDate(r.dueDate)}</span>
                        ) : (
                          formatDate(r.dueDate)
                        )}
                      </td>
                      <td className="n t-num">{hoursText(r.minutes)}</td>
                      {finance ? (
                        <>
                          <td className="n t-num">{r.finance ? money(r.finance.revenue) : ''}</td>
                          <td className="n t-num">{r.finance ? money(r.finance.cost) : ''}</td>
                          <td className="n t-num">{r.finance ? money(r.finance.profit) : ''}</td>
                        </>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {creating ? (
        <ProjectDialog
          onClose={() => setCreating(false)}
          onSaved={(id) => router.push(`/projects/${id}`)}
        />
      ) : null}
    </>
  );
}
