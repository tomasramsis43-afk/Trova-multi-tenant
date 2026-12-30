'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import {
  canLogTime,
  isClosed,
  PROJECT_STATUS,
  PROJECTS,
  TASKS,
  TIME,
  type ProjectDetail,
  type ProjectStatus,
  type Task,
  type TaskStatus,
  type TimeList,
} from '../../../../components/projects/data';
import { ProjectBilling } from '../../../../components/projects/billing';
import { ProjectDocuments } from '../../../../components/projects/documents';
import { Overview } from '../../../../components/projects/overview';
import { ProjectSubcontracts } from '../../../../components/projects/subcontracts';
import { SiteDiary } from '../../../../components/projects/site-diary';
import { ProjectDialog } from '../../../../components/projects/project-dialog';
import { TaskBoard } from '../../../../components/projects/task-board';
import { TaskDialog } from '../../../../components/projects/task-dialog';
import { TimeDialog } from '../../../../components/projects/time-dialog';
import { TimeTable } from '../../../../components/projects/time-table';
import {
  ConfirmDialog,
  Messages,
  Segments,
  useAction,
  useLoad,
} from '../../../../components/sales/common';
import { Alert, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';
import { buildsSites } from '../../../../lib/sector-screens';

type Tab = 'overview' | 'tasks' | 'time' | 'documents' | 'billing' | 'subcontracts' | 'diary';
const TABS: [Tab, string][] = [
  ['overview', 'نظرة عامة'],
  ['tasks', 'المهام'],
  ['time', 'الوقت'],
  ['diary', 'يومية الموقع'],
  ['documents', 'المستندات'],
  ['billing', 'الفوترة'],
  ['subcontracts', 'مقاولو الباطن'],
];

function ProjectView() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const params = useSearchParams();
  const asked = params.get('tab');
  const [tab, setTab] = useState<Tab>(TABS.find(([t]) => t === asked)?.[0] ?? 'overview');
  const project = useLoad(() => api<ProjectDetail>(`${PROJECTS}/${id}`), id);
  const [asking, setAsking] = useState<'edit' | 'done' | 'delete' | null>(null);
  const { busy, error, run } = useAction();
  // A link to another tab of the project already open, as a notification's is.
  useEffect(() => {
    const linked = TABS.find(([t]) => t === asked)?.[0];
    if (linked) setTab(linked);
  }, [asked]);

  if (!project.data) {
    return project.error ? <Alert tone="bad" title={project.error} /> : <Loading />;
  }
  const p = project.data;
  const manage = can(access, 'projects.projects.manage');
  const closed = isClosed(p.status);
  const open = p.tasks.total - p.tasks.done;
  const status = PROJECT_STATUS[p.status];

  function show(next: Tab) {
    setTab(next);
    router.replace(`/projects/${id}?tab=${next}`, { scroll: false });
    project.reload();
  }

  async function setStatus(next: ProjectStatus) {
    await run(async () => {
      await api(`${PROJECTS}/${id}/status`, { method: 'POST', body: { status: next } });
    });
    setAsking(null);
    project.reload();
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/projects">{tr('المشاريع')}</Link>
          </p>
          <h1>{p.name}</h1>
          <p className="t-num t-muted">{p.code}</p>
        </div>
        <div className="t-row t-push">
          <span className={`t-badge ${status.tone}`}>{tr(status.text)}</span>
          {access.modules.includes('accounting') && can(access, 'accounting.journal.post') ? (
            <Link className="t-btn t-btn-secondary" href={`/accounting/expenses?project=${id}`}>
              {tr('مصروف على المشروع')}
            </Link>
          ) : null}
          {manage ? (
            <>
              <select
                className="t-select"
                style={{ width: 'auto' }}
                aria-label={tr('حالة المشروع')}
                value={p.status}
                disabled={busy}
                onChange={(e) => {
                  const next = e.target.value as ProjectStatus;
                  if (next === 'done' && open > 0) setAsking('done');
                  else void setStatus(next);
                }}
              >
                {Object.entries(PROJECT_STATUS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {tr(v.text)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('edit')}
              >
                {tr('تعديل')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                disabled={busy}
                onClick={() => setAsking('delete')}
              >
                {tr('حذف')}
              </button>
            </>
          ) : null}
        </div>
      </div>
      <Messages error={error ?? project.error} />
      <div style={{ overflowX: 'auto' }}>
        <Segments<Tab>
          label={tr('أقسام المشروع')}
          value={tab}
          onChange={show}
          options={TABS.filter(([k]) =>
            k === 'billing'
              ? can(access, 'projects.finance.view') && access.modules.includes('sales')
              : k === 'subcontracts'
                ? can(access, 'projects.finance.view') &&
                  access.modules.includes('purchases') &&
                  buildsSites(access.company?.sector)
                : k === 'diary'
                  ? buildsSites(access.company?.sector)
                  : true,
          ).map(([k, text]) => [k, tr(text)])}
        />
      </div>
      {tab === 'billing' ? (
        <ProjectBilling
          project={p}
          onChange={project.reload}
          claiming={params.get('claim') === '1'}
        />
      ) : null}
      {tab === 'subcontracts' ? <ProjectSubcontracts project={p} /> : null}
      {tab === 'diary' ? <SiteDiary project={p} /> : null}
      {tab === 'overview' ? <Overview project={p} onChange={project.reload} /> : null}
      {tab === 'tasks' ? <Tasks project={p} /> : null}
      {tab === 'time' ? <Time project={p} /> : null}
      {tab === 'documents' ? <ProjectDocuments projectId={id} closed={closed} /> : null}

      {asking === 'edit' ? (
        <ProjectDialog
          project={p}
          onClose={() => setAsking(null)}
          onSaved={() => {
            setAsking(null);
            project.reload();
          }}
        />
      ) : null}
      {asking === 'done' ? (
        <ConfirmDialog
          title={tr('إنهاء المشروع')}
          confirm={tr('أنهِ المشروع')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() => void setStatus('done')}
        >
          {tr(
            'في المشروع {open} من المهام لم تنته بعد. بعد الإنهاء لا تُضاف مهام ولا ساعات حتى تعيده إلى الجاري.',
            { open },
          )}
        </ConfirmDialog>
      ) : null}
      {asking === 'delete' ? (
        <ConfirmDialog
          title={tr('حذف المشروع')}
          confirm={tr('نعم، احذفه')}
          danger
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void run(async () => {
              await api(`${PROJECTS}/${id}`, { method: 'DELETE' });
              router.push('/projects');
            }).then((ok) => ok || setAsking(null))
          }
        >
          {tr(
            'يُحذف المشروع ومهامه ومراحله ومركز تكلفته نهائيًا. المشروع الذي له مستندات أو قيود أو ساعات لا يُحذف.',
          )}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function Tasks({ project }: { project: ProjectDetail }) {
  const { me, access } = useSession();
  const closed = isClosed(project.status);
  const manage = !closed && can(access, 'projects.tasks.manage');
  const list = useLoad(() => api<Task[]>(`${PROJECTS}/${project.id}/tasks`), project.id);
  const [editing, setEditing] = useState<Task | 'new' | null>(null);
  const [timing, setTiming] = useState<string | null>(null);
  const { error, run } = useAction();

  async function move(task: Task, status: TaskStatus) {
    await run(async () => {
      await api(`${TASKS}/${task.id}`, { method: 'PATCH', body: { status } });
    });
    list.reload();
  }
  const saved = () => {
    setEditing(null);
    setTiming(null);
    list.reload();
  };

  return (
    <>
      <Messages error={list.error ?? error} />
      {closed ? <Alert tone="info" title={tr('المشروع مغلق، فلا تتغير مهامه.')} /> : null}
      {manage ? (
        <div className="t-row">
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setEditing('new')}
          >
            {tr('مهمة جديدة')}
          </button>
        </div>
      ) : null}
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : (
        <TaskBoard
          tasks={list.data}
          movable={(t) => !closed && (manage || t.assigneeId === me.user.id)}
          onMove={(t, s) => void move(t, s)}
          onOpen={setEditing}
        />
      )}
      {editing ? (
        <TaskDialog
          projectId={project.id}
          task={editing === 'new' ? undefined : editing}
          milestones={project.milestones}
          closed={closed}
          onLogTime={
            !closed && editing !== 'new' && canLogTime(access)
              ? () => {
                  setTiming(editing.id);
                  setEditing(null);
                }
              : undefined
          }
          onClose={() => setEditing(null)}
          onSaved={saved}
        />
      ) : null}
      {timing ? (
        <TimeDialog
          projectId={project.id}
          taskId={timing}
          onClose={() => setTiming(null)}
          onSaved={saved}
        />
      ) : null}
    </>
  );
}

function Time({ project }: { project: ProjectDetail }) {
  const { access } = useSession();
  const closed = isClosed(project.status);
  const list = useLoad(() => api<TimeList>(`${TIME}?projectId=${project.id}`), project.id);
  const [adding, setAdding] = useState(false);
  const all = can(access, 'projects.time.manage') || can(access, 'projects.finance.view');

  return (
    <>
      <Messages error={list.error} />
      <div className="t-row">
        {all ? null : <span className="t-muted">{tr('تظهر هنا ساعاتك أنت فقط.')}</span>}
        {!closed && canLogTime(access) ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setAdding(true)}
          >
            {tr('تسجيل وقت')}
          </button>
        ) : null}
      </div>
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          <TimeTable list={list.data} readOnly={closed} onChange={list.reload} />
        </section>
      )}
      {adding ? (
        <TimeDialog
          projectId={project.id}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}

export default function ProjectPage() {
  return (
    <Suspense fallback={<Loading />}>
      <ProjectView />
    </Suspense>
  );
}
