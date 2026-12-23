'use client';

import { useState, type DragEvent } from 'react';
import { formatDate } from '../../lib/format';
import { hoursText, isOverdue, TASK_STATUS, type Task, type TaskStatus, usePeople } from './data';
import { tr } from '../../lib/i18n';

const DRAG = 'application/x-trova-task';

/** A column per status. Cards are dragged between them, or their status is set in the dialog. */
export function TaskBoard({
  tasks,
  movable,
  onMove,
  onOpen,
}: {
  tasks: Task[];
  movable: (task: Task) => boolean;
  onMove: (task: Task, status: TaskStatus) => void;
  onOpen: (task: Task) => void;
}) {
  const { personName } = usePeople();
  const [over, setOver] = useState<TaskStatus | null>(null);

  const target = (status: TaskStatus) => ({
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG)) return;
      e.preventDefault();
      setOver(status);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver(null);
      const task = tasks.find((t) => t.id === e.dataTransfer.getData(DRAG));
      if (task && task.status !== status) onMove(task, status);
    },
  });

  return (
    <div className="t-board">
      {(Object.entries(TASK_STATUS) as [TaskStatus, string][]).map(([status, title]) => {
        const column = tasks.filter((t) => t.status === status);
        return (
          <section
            key={status}
            className="t-board-col"
            aria-label={tr(title)}
            data-over={over === status || undefined}
            {...target(status)}
          >
            <header className="t-board-h">
              <h2>{tr(title)}</h2>
              <span className="t-num t-muted">{column.length}</span>
            </header>
            {column.map((t) => (
              <button
                key={t.id}
                type="button"
                className="t-lead"
                draggable={movable(t)}
                onClick={() => onOpen(t)}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG, t.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
              >
                <b>{t.title}</b>
                <span className="t-row">
                  {t.highPriority ? (
                    <span className="t-badge is-warn">{tr('مهمة عاجلة')}</span>
                  ) : null}
                  {t.minutes || t.estimatedMinutes ? (
                    <span className="t-num t-muted" dir="ltr">
                      {hoursText(t.minutes)}
                      {t.estimatedMinutes ? ` / ${hoursText(t.estimatedMinutes)}` : ''}
                    </span>
                  ) : null}
                  <span className="t-lead-owner t-push">{personName(t.assigneeId)}</span>
                </span>
                {t.dueDate ? (
                  <span
                    className={`t-lead-next${status !== 'done' && isOverdue(t.dueDate) ? ' is-bad' : ''}`}
                  >
                    {status !== 'done' && isOverdue(t.dueDate) ? tr('متأخرة: ') : tr('التسليم: ')}
                    <span className="t-num">{formatDate(t.dueDate)}</span>
                  </span>
                ) : null}
              </button>
            ))}
          </section>
        );
      })}
    </div>
  );
}
