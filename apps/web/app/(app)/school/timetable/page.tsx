'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  SCHOOL,
  WEEKDAYS,
  words,
  type GroupRow,
  type Period,
  type Subject,
  type Teachers,
} from '../../../../components/school/data';
import { PeriodDialog } from '../../../../components/school/period-dialog';
import { useSave } from '../../../../components/school/dialogs';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../lib/messages/school';
import { can, canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

/** The week's lessons, of all classes or of one class or teacher. It prints as shown. */
export default function TimetablePage() {
  const { access } = useSession();
  const w = words(access.company.sector);
  const manage = access.subscription.writable && can(access, 'school.students.manage');
  const staffLink = access.subscription.writable && canCompany(access, 'school.students.manage');
  const [group, setGroup] = useState('');
  const [teacher, setTeacher] = useState('');
  const [adding, setAdding] = useState(false);
  const data = useLoad(
    async () => ({
      periods: await api<Period[]>(`${SCHOOL}/timetable`),
      groups: await api<GroupRow[]>(`${SCHOOL}/groups?kind=class`),
      subjects: await api<Subject[]>(`${SCHOOL}/subjects`),
      staff: await api<Teachers>(`${SCHOOL}/teachers`),
    }),
    '',
    SCHOOL_ERRORS,
  );
  const removal = useSave(() => data.reload());
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { periods, groups, subjects, staff } = data.data;
  const shown = periods.filter(
    (p) => (!group || p.groupId === group) && (!teacher || p.teacherId === teacher),
  );
  const days = WEEKDAYS.map((name, day) => ({
    name,
    lessons: shown.filter((p) => p.weekday === day),
  })).filter((d) => d.lessons.length);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('جدول الحصص')}</h1>
        <div className="t-row t-push">
          {staffLink ? (
            <Link href="/school/teachers" className="t-btn t-btn-ghost">
              {tr(w.staff)}
            </Link>
          ) : null}
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            {tr('طباعة')}
          </button>
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
              {tr('حصة جديدة')}
            </button>
          ) : null}
        </div>
      </div>
      {removal.error ? <Alert tone="bad" title={removal.error} /> : null}
      <div className="t-row">
        <SelectField label={tr(w.group)} value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="">{tr('الكل')}</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr(w.teachers)}
          value={teacher}
          onChange={(e) => setTeacher(e.target.value)}
        >
          <option value="">{tr('الكل')}</option>
          {staff.teachers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </SelectField>
      </div>
      {days.length === 0 ? (
        <Empty title={tr('لا توجد حصص بعد')} icon="info" />
      ) : (
        days.map((d) => (
          <section className="t-panel" key={d.name}>
            <div className="t-panel-h">
              <h2>{tr(d.name)}</h2>
            </div>
            <div className="t-panel-b">
              <ul>
                {d.lessons.map((p) => (
                  <li key={p.id} className="t-row">
                    <span className="t-num" dir="ltr">
                      {p.starts} - {p.ends}
                    </span>
                    <Link href={`/school/groups/${p.groupId}`}>{p.group}</Link>
                    <span>{p.subject}</span>
                    {p.teacher ? <span>{p.teacher}</span> : null}
                    {p.room ? <span>{p.room}</span> : null}
                    {manage ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm t-push"
                        disabled={removal.busy}
                        onClick={() =>
                          void removal.save(() =>
                            api(`${SCHOOL}/periods/${p.id}`, { method: 'DELETE' }),
                          )
                        }
                      >
                        {tr('حذف')}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ))
      )}
      {adding ? (
        <PeriodDialog
          groups={groups.filter((g) => g.isActive)}
          groupId={group}
          subjects={subjects.filter((s) => s.isActive)}
          teachers={staff.teachers.filter((t) => t.isActive)}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
