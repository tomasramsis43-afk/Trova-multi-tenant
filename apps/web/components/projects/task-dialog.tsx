'use client';

import { useId, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { fieldGrid, Messages, useAction } from '../sales/common';
import { Dialog, Field, SelectField } from '../ui';
import {
  hoursText,
  parseHours,
  PROJECTS,
  TASK_STATUS,
  TASKS,
  usePeople,
  type Milestone,
  type Task,
  type TaskStatus,
} from './data';
import { tr } from '../../lib/i18n';

/**
 * A task: everything with the right to manage tasks, only the status of one's own without
 * it, and read-only otherwise (and on a closed project).
 */
export function TaskDialog({
  projectId,
  task,
  milestones,
  closed,
  onLogTime,
  onClose,
  onSaved,
}: {
  projectId: string;
  task?: Task;
  milestones: Milestone[];
  closed: boolean;
  onLogTime?: () => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { me, access } = useSession();
  const { people, personName } = usePeople();
  const descriptionId = useId();
  const manage = !closed && can(access, 'projects.tasks.manage');
  const mayMove = manage || (!closed && task?.assigneeId === me.user.id);
  const [form, setForm] = useState({
    title: task?.title ?? '',
    description: task?.description ?? '',
    assigneeId: task?.assigneeId ?? '',
    dueDate: task?.dueDate ?? '',
    highPriority: task?.highPriority ?? false,
    estimate: task?.estimatedMinutes ? hoursText(task.estimatedMinutes) : '',
    milestoneId: task?.milestoneId ?? '',
    status: task?.status ?? ('todo' as TaskStatus),
  });
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useAction();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const estimate = parseHours(form.estimate);
  const estimateOk = !form.estimate.trim() || estimate !== null;
  const valid = Boolean(form.title.trim()) && estimateOk;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!mayMove || !valid) return;
    const body = manage
      ? {
          title: form.title.trim(),
          description: form.description.trim() || null,
          // Only when it changed: the assignee may have left the company since.
          ...(!task || form.assigneeId !== (task.assigneeId ?? '')
            ? { assigneeId: form.assigneeId || null }
            : {}),
          dueDate: form.dueDate || null,
          highPriority: form.highPriority,
          estimatedMinutes: estimate,
          milestoneId: form.milestoneId || null,
          status: form.status,
        }
      : { status: form.status };
    await run(async () => {
      await api(task ? `${TASKS}/${task.id}` : `${PROJECTS}/${projectId}/tasks`, {
        method: task ? 'PATCH' : 'POST',
        body,
      });
      onSaved();
    });
  }

  async function remove() {
    const ok = await run(async () => {
      await api(`${TASKS}/${task!.id}`, { method: 'DELETE' });
      onSaved();
    });
    if (!ok) setAsking(false);
  }

  return (
    <Dialog
      wide
      title={task ? tr('المهمة') : tr('مهمة جديدة')}
      onClose={onClose}
      footer={
        <>
          {task && manage ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              disabled={busy}
              onClick={() => (asking ? void remove() : setAsking(true))}
            >
              {asking ? tr('تأكيد حذف المهمة') : tr('حذف')}
            </button>
          ) : null}
          {task && onLogTime ? (
            <button type="button" className="t-btn t-btn-secondary" onClick={onLogTime}>
              {tr('سجّل وقتًا')}
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost t-push" onClick={onClose}>
            {mayMove ? tr('إلغاء') : tr('إغلاق')}
          </button>
          {mayMove ? (
            <button
              type="submit"
              form="task-form"
              className="t-btn t-btn-primary"
              disabled={busy || !valid}
            >
              {tr('حفظ')}
            </button>
          ) : null}
        </>
      }
    >
      <Messages error={error} />
      <form id="task-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <Field
          label={tr('عنوان المهمة')}
          maxLength={200}
          required
          disabled={!manage}
          value={form.title}
          onChange={(e) => set({ title: e.target.value })}
        />
        <div className="t-field">
          <label className="t-label" htmlFor={descriptionId}>
            {tr('الوصف')}
          </label>
          <textarea
            id={descriptionId}
            className="t-textarea"
            maxLength={4000}
            disabled={!manage}
            value={form.description}
            onChange={(e) => set({ description: e.target.value })}
          />
        </div>
        <div style={fieldGrid}>
          <SelectField
            label={tr('الحالة')}
            value={form.status}
            disabled={!mayMove}
            onChange={(e) => set({ status: e.target.value as TaskStatus })}
          >
            {Object.entries(TASK_STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={tr('المكلَّف')}
            value={form.assigneeId}
            disabled={!manage}
            onChange={(e) => set({ assigneeId: e.target.value })}
          >
            <option value="">{tr('بدون مكلَّف')}</option>
            {form.assigneeId && !people.some((p) => p.userId === form.assigneeId) ? (
              <option value={form.assigneeId}>{personName(form.assigneeId)}</option>
            ) : null}
            {people.map((p) => (
              <option key={p.userId} value={p.userId}>
                {personName(p.userId)}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('تاريخ التسليم')}
            type="date"
            disabled={!manage}
            value={form.dueDate}
            onChange={(e) => set({ dueDate: e.target.value })}
          />
          <Field
            label={tr('الساعات المقدرة')}
            dir="ltr"
            placeholder="2:00"
            maxLength={7}
            disabled={!manage}
            value={form.estimate}
            error={estimateOk ? null : tr('وقت غير صحيح')}
            onChange={(e) => set({ estimate: e.target.value })}
          />
          <SelectField
            label={tr('المرحلة', undefined, 'project')}
            value={form.milestoneId}
            disabled={!manage}
            onChange={(e) => set({ milestoneId: e.target.value })}
          >
            <option value="">{tr('بدون مرحلة')}</option>
            {milestones.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </SelectField>
        </div>
        <label className="t-check">
          <input
            type="checkbox"
            checked={form.highPriority}
            disabled={!manage}
            onChange={(e) => set({ highPriority: e.target.checked })}
          />
          {tr('أولوية عالية')}
        </label>
      </form>
    </Dialog>
  );
}
