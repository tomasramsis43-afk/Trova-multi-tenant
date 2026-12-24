'use client';

import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { can, type Access } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin, useLoad } from '../sales/common';
import { tr } from '../../lib/i18n';

export const PROJECTS = '/v1/projects';
export const TASKS = '/v1/projects/tasks';
export const TIME = '/v1/projects/time';
export const MILESTONES = '/v1/projects/milestones';

export type ProjectStatus = 'active' | 'on_hold' | 'done' | 'cancelled';
export type TaskStatus = 'todo' | 'doing' | 'review' | 'done';

export interface ProjectRef {
  id: string;
  code: string;
  name: string;
}
export interface ProjectOption extends ProjectRef {
  customerId: string | null;
  status: ProjectStatus;
}
export interface Finance {
  revenue: string;
  cost: string;
  profit: string;
}
export interface ProjectRow extends ProjectRef {
  status: ProjectStatus;
  customer: { id: string; code: string; nameAr: string } | null;
  managerId: string | null;
  startDate: string | null;
  dueDate: string | null;
  tasks: { total: number; done: number; overdue: number };
  minutes: number;
  contractValue: string | null;
  budget: string | null;
  finance: Finance | null;
}
export interface Milestone {
  id: string;
  name: string;
  dueDate: string | null;
  amount: string | null;
  reachedAt: string | null;
  tasks: { total: number; done: number };
}
export interface Account {
  id: string;
  code: string;
  nameAr: string;
  type: 'revenue' | 'expense';
  amount: string;
}
export interface ProjectDetail extends Omit<ProjectRow, 'finance'> {
  notes: string | null;
  hourlyCost: string | null;
  closedAt: string | null;
  milestones: Milestone[];
  finance: (Finance & { timeCost: string; committed?: string; accounts: Account[] }) | null;
}
export interface Task {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  highPriority: boolean;
  assigneeId: string | null;
  dueDate: string | null;
  estimatedMinutes: number | null;
  minutes: number;
  milestoneId: string | null;
  completedAt: string | null;
}
export interface MyTask extends Task {
  project: ProjectRef;
}
export interface TimeEntry {
  id: string;
  date: string;
  minutes: number;
  note: string | null;
  userId: string;
  project: ProjectRef;
  task: { id: string; title: string } | null;
}
export interface TimeList {
  rows: TimeEntry[];
  totalMinutes: number;
}
export interface Person {
  userId: string;
  email: string;
}

export const PROJECT_STATUS: Record<ProjectStatus, { text: string; tone: string }> = {
  active: { text: 'جارٍ', tone: 'is-info' },
  on_hold: { text: 'متوقف مؤقتًا', tone: 'is-warn' },
  done: { text: 'منتهٍ', tone: 'is-ok' },
  cancelled: { text: 'ملغى', tone: 'is-bad' },
};

export const TASK_STATUS: Record<TaskStatus, string> = {
  todo: 'مطلوبة',
  doing: 'جارية',
  review: 'للمراجعة',
  done: 'تمت',
};

export const isClosed = (status: ProjectStatus) => status === 'done' || status === 'cancelled';

/** Documents may name a project only with the app on and the right to see projects. */
export const canPickProject = (access: Access) =>
  access.modules.includes('projects') &&
  can(access, 'projects.projects.view') &&
  // Projects have no branch: holding the right for a branch opens nothing of them.
  !access.branchOnly?.includes('projects.projects.view');

/** Own hours, or the team's: either right records time. */
export const canLogTime = (access: Access) =>
  can(access, 'projects.time.log') || can(access, 'projects.time.manage');

/** Minutes as hours and minutes: 90 -> 1:30 */
export function hoursText(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

/** "1.5" or "1:30" hours as whole minutes; null when it is neither, or not above zero. */
export function parseHours(text: string): number | null {
  const v = latin(text);
  const clock = /^(\d{1,4}):([0-5]\d)$/.exec(v);
  const minutes = clock
    ? Number(clock[1]) * 60 + Number(clock[2])
    : /^(\d{1,4}(\.\d{1,2})?|\.\d{1,2})$/.test(v)
      ? Math.round(Number(v) * 60)
      : 0;
  return minutes > 0 ? minutes : null;
}

export const isOverdue = (day: string | null, now = today()) => Boolean(day) && day! < now;

/** The people a project or a task can be given to, and how to name one. */
export function usePeople() {
  const { me } = useSession();
  const { data } = useLoad(() => api<Person[]>(`${PROJECTS}/people`), 'people');
  const personName = (id: string | null) =>
    id === null
      ? tr('بدون مسؤول')
      : id === me.user.id
        ? tr('أنا')
        : (data?.find((p) => p.userId === id)?.email ?? tr('مستخدم سابق'));
  return { people: data ?? [], personName };
}
