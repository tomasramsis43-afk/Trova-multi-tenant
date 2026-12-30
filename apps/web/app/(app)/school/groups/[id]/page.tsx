'use client';

import Link from 'next/link';
import { use, useState } from 'react';
import { Attendance, GradesPanel } from '../../../../../components/school/attendance';
import {
  SCHOOL,
  words,
  type GroupDetail,
  type GroupRow,
  type Options,
} from '../../../../../components/school/data';
import { EnrollDialog, GroupDialog } from '../../../../../components/school/dialogs';
import { PromoteDialog } from '../../../../../components/school/promote-dialog';
import { Pending, useLoad } from '../../../../../components/purchases/common';
import { Empty } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatAmount } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../../lib/messages/school';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

type Tab = 'students' | 'attendance' | 'grades';
const TABS = [
  ['attendance', 'الحضور'],
  ['grades', 'الدرجات'],
] as const;

export default function GroupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { access } = useSession();
  const w = words(access.company.sector);
  const writable = access.subscription.writable;
  const manage = writable && can(access, 'school.students.manage');
  const enroll = writable && can(access, 'school.enroll');
  const teach = can(access, 'school.attendance');
  const money = can(access, 'school.fees.view');
  const [tab, setTab] = useState<Tab>('students');
  const [open, setOpen] = useState<'enroll' | 'edit' | 'promote' | null>(null);
  const data = useLoad(
    async () => ({
      group: await api<GroupDetail>(`${SCHOOL}/groups/${id}`),
      options: enroll || manage ? await api<Options>(`${SCHOOL}/options`) : null,
      groups: enroll ? await api<GroupRow[]>(`${SCHOOL}/groups`) : [],
    }),
    id,
    SCHOOL_ERRORS,
  );
  const saved = () => {
    setOpen(null);
    data.reload();
  };
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { group, options, groups } = data.data;
  const inside = new Set(
    group.enrollments.filter((e) => e.status === 'active').map((e) => e.studentId),
  );

  return (
    <>
      <div className="t-ph">
        <h1>{group.name}</h1>
        <div className="t-row t-push">
          <Link href="/school" className="t-btn t-btn-ghost">
            {tr(w.groups)}
          </Link>
          {manage ? (
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setOpen('edit')}>
              {tr('تعديل')}
            </button>
          ) : null}
          {enroll && inside.size ? (
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setOpen('promote')}>
              {tr('الترقية للسنة الجديدة')}
            </button>
          ) : null}
          {enroll && group.isActive ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen('enroll')}>
              {tr(w.enroll)}
            </button>
          ) : null}
        </div>
      </div>
      <p>
        {[
          group.level,
          group.teacher,
          money && group.fee !== null ? `${tr('الرسوم')} ${formatAmount(group.fee)}` : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {teach ? (
        <div className="t-row" role="group" aria-label={tr('القسم')}>
          {([['students', w.students], ...TABS] as const).map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-pressed={tab === key}
              className={`t-btn t-btn-sm ${tab === key ? 't-btn-secondary' : 't-btn-ghost'}`}
              onClick={() => setTab(key)}
            >
              {tr(label)}
            </button>
          ))}
        </div>
      ) : null}
      {tab === 'attendance' ? (
        <Attendance groupId={id} writable={writable} />
      ) : tab === 'grades' ? (
        <GradesPanel groupId={id} writable={writable} />
      ) : group.enrollments.length === 0 ? (
        <Empty title={tr('لا يوجد مسجلون بعد')} icon="info" />
      ) : (
        <section className="t-panel t-panel-b">
          <ul>
            {group.enrollments.map((e) => (
              <li key={e.id} className="t-row">
                <Link href={`/school/students/${e.studentId}`}>{e.student}</Link>
                {e.status === 'withdrawn' ? (
                  <span className="t-badge is-bad">{tr('منسحب')}</span>
                ) : null}
                <Link
                  className="t-btn t-btn-ghost t-btn-sm t-push"
                  href={`/school/certificates/${e.id}`}
                >
                  {tr('الشهادة')}
                </Link>
                {money ? (
                  <Link className="t-btn t-btn-ghost t-btn-sm" href={`/school/enrollments/${e.id}`}>
                    {tr('الرسوم والأقساط')}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
      {open === 'promote' && options ? (
        <PromoteDialog
          group={group}
          groups={groups}
          options={options}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {open === 'enroll' && options ? (
        <EnrollDialog
          group={group}
          enrolled={inside}
          options={options}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {open === 'edit' && options ? (
        <GroupDialog
          group={group}
          branches={options.branches}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
    </>
  );
}
