'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { ConfirmDialog, Messages, useAction } from '../sales/common';
import { Empty } from '../ui';
import { hoursText, TIME, usePeople, type TimeEntry, type TimeList } from './data';
import { TimeDialog } from './time-dialog';
import { tr } from '../../lib/i18n';

/** Time entries with their total; one's own can be changed, the team's with the right. */
export function TimeTable({
  list,
  showProject,
  readOnly,
  onChange,
}: {
  list: TimeList;
  showProject?: boolean;
  /** A closed project takes no changes. */
  readOnly?: boolean;
  onChange: () => void;
}) {
  const { me, access } = useSession();
  const { personName } = usePeople();
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [removing, setRemoving] = useState<TimeEntry | null>(null);
  const { busy, error, run } = useAction();
  const may = (e: TimeEntry) =>
    !readOnly &&
    (can(access, 'projects.time.manage') ||
      (e.userId === me.user.id && can(access, 'projects.time.log')));

  async function remove(e: TimeEntry) {
    await run(async () => {
      await api(`${TIME}/${e.id}`, { method: 'DELETE' });
    });
    setRemoving(null);
    onChange();
  }

  return (
    <>
      <Messages error={error} />
      {/* The server answers 200 entries at most; its total still covers them all. */}
      {list.rows.length >= 200 ? (
        <p className="t-panel-b t-muted" style={{ margin: 0 }}>
          {tr('تظهر أحدث {n} تسجيلًا، والمجموع يشمل الكل.', { n: list.rows.length })}
        </p>
      ) : null}
      {list.rows.length === 0 ? (
        <Empty title={tr('لا توجد ساعات مسجلة')} icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('التاريخ')}</th>
                {showProject ? <th>{tr('المشروع')}</th> : null}
                <th>{tr('المهمة')}</th>
                <th>{tr('الشخص')}</th>
                <th>{tr('ما أُنجز')}</th>
                <th className="n">{tr('الساعات')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.rows.map((e) => {
                const what = `${formatDate(e.date)} ${hoursText(e.minutes)}`;
                return (
                  <tr key={e.id}>
                    <td className="t-num">{formatDate(e.date)}</td>
                    {showProject ? (
                      <td>
                        <Link href={`/projects/${e.project.id}?tab=time`}>
                          <span className="t-num">{e.project.code}</span> {e.project.name}
                        </Link>
                      </td>
                    ) : null}
                    <td>{e.task?.title ?? ''}</td>
                    <td>{personName(e.userId)}</td>
                    <td>{e.note ?? ''}</td>
                    <td className="n t-num">{hoursText(e.minutes)}</td>
                    <td>
                      {may(e) ? (
                        <span className="t-row" style={{ flexWrap: 'nowrap' }}>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-label={tr('تعديل {what}', { what })}
                            onClick={() => setEditing(e)}
                          >
                            {tr('تعديل')}
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-label={tr('حذف {what}', { what })}
                            onClick={() => setRemoving(e)}
                          >
                            {tr('حذف')}
                          </button>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={showProject ? 5 : 4}>
                  <b>{tr('المجموع')}</b>
                </td>
                <td className="n t-num">
                  <b>{hoursText(list.totalMinutes)}</b>
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {editing ? (
        <TimeDialog
          entry={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChange();
          }}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={tr('حذف الوقت')}
          confirm={tr('نعم، احذفه')}
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() => void remove(removing)}
        >
          {tr('يُحذف تسجيل {hours} بتاريخ {date}.', {
            hours: hoursText(removing.minutes),
            date: formatDate(removing.date),
          })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
