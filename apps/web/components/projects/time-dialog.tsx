'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { fieldGrid, Messages, useAction, useLoad } from '../sales/common';
import { Dialog, Field, SelectField } from '../ui';
import {
  hoursText,
  parseHours,
  PROJECTS,
  TIME,
  usePeople,
  type ProjectOption,
  type Task,
  type TimeEntry,
} from './data';
import { tr } from '../../lib/i18n';

/** The server takes no date after tomorrow. */
function tomorrow(): string {
  const d = new Date(`${today()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Adds or edits time worked. Without a project given, it is picked first, then its task. */
export function TimeDialog({
  entry,
  projectId,
  taskId,
  onClose,
  onSaved,
}: {
  entry?: TimeEntry;
  projectId?: string;
  taskId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { me, access } = useSession();
  const manage = can(access, 'projects.time.manage');
  const { people, personName } = usePeople();
  const fixed = entry?.project.id ?? projectId;
  const [project, setProject] = useState(fixed ?? '');
  const [task, setTask] = useState(entry?.task?.id ?? taskId ?? '');
  const [date, setDate] = useState(entry?.date ?? today());
  const [hours, setHours] = useState(entry ? hoursText(entry.minutes) : '');
  const [note, setNote] = useState(entry?.note ?? '');
  const [userId, setUserId] = useState(me.user.id);
  const options = useLoad(
    async () => (fixed ? [] : await api<ProjectOption[]>(`${PROJECTS}/options`)),
    fixed ?? 'options',
  );
  const tasks = useLoad(
    async () => ({
      project,
      rows: project ? await api<Task[]>(`${PROJECTS}/${project}/tasks`) : [],
    }),
    project,
  );
  const rows = tasks.data?.project === project ? tasks.data.rows : [];
  const { busy, error, run } = useAction();
  const minutes = parseHours(hours);
  const tooLong = minutes !== null && minutes > 1440;
  const valid = Boolean(project && date && minutes) && !tooLong;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const body = {
      date,
      minutes,
      note: note.trim() || null,
      taskId: task || null,
      ...(!entry && userId !== me.user.id ? { userId } : {}),
    };
    await run(async () => {
      await api(entry ? `${TIME}/${entry.id}` : `${PROJECTS}/${project}/time`, {
        method: entry ? 'PATCH' : 'POST',
        body,
      });
      onSaved();
    });
  }

  return (
    <Dialog
      title={entry ? tr('تعديل الوقت') : tr('تسجيل وقت')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="time-form"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
          >
            {tr('حفظ')}
          </button>
        </>
      }
    >
      <Messages error={error ?? options.error ?? tasks.error} />
      <form id="time-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        {fixed ? null : (
          <SelectField
            label={tr('المشروع')}
            value={project}
            onChange={(e) => {
              setProject(e.target.value);
              setTask('');
            }}
          >
            <option value="">{tr('اختر المشروع')}</option>
            {options.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} {p.name}
              </option>
            ))}
          </SelectField>
        )}
        <SelectField label={tr('المهمة')} value={task} onChange={(e) => setTask(e.target.value)}>
          <option value="">{tr('بدون مهمة')}</option>
          {task && !rows.some((t) => t.id === task) ? (
            <option value={task}>{entry?.task?.title ?? tr('المهمة المختارة')}</option>
          ) : null}
          {rows.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </SelectField>
        <div style={fieldGrid}>
          <Field
            label={tr('التاريخ')}
            type="date"
            max={tomorrow()}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <Field
            label={tr('الساعات')}
            dir="ltr"
            placeholder="1:30"
            hint={tr('مثل 1.5 أو 1:30')}
            maxLength={7}
            value={hours}
            error={
              tooLong ? tr('أكثر من 24 ساعة') : hours.trim() && !minutes ? tr('وقت غير صحيح') : null
            }
            onChange={(e) => setHours(e.target.value)}
          />
        </div>
        {manage && !entry ? (
          <SelectField
            label={tr('الشخص')}
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
          >
            <option value={me.user.id}>{tr('أنا')}</option>
            {people
              .filter((p) => p.userId !== me.user.id)
              .map((p) => (
                <option key={p.userId} value={p.userId}>
                  {personName(p.userId)}
                </option>
              ))}
          </SelectField>
        ) : null}
        <Field
          label={tr('ماذا أُنجز؟ (اختياري)')}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </form>
    </Dialog>
  );
}
