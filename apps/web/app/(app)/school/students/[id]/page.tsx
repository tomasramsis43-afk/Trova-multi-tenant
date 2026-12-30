'use client';

import Link from 'next/link';
import { use } from 'react';
import {
  MARKS,
  SCHOOL,
  words,
  type Mark,
  type StudentRecord,
} from '../../../../../components/school/data';
import { Pending, useLoad } from '../../../../../components/purchases/common';
import { Empty } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../../lib/messages/school';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

/** A student's own sheet: classes, attendance and marks. It prints as the report card. */
export default function StudentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { access } = useSession();
  const w = words(access.company.sector);
  const data = useLoad(() => api<StudentRecord>(`${SCHOOL}/students/${id}`), id, SCHOOL_ERRORS);
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const s = data.data;
  return (
    <>
      <div className="t-ph">
        <h1>{s.name}</h1>
        <div className="t-row t-push">
          <Link href="/school/students" className="t-btn t-btn-ghost">
            {tr(w.students)}
          </Link>
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            {tr('طباعة')}
          </button>
        </div>
      </div>
      {s.enrollments.length === 0 ? (
        <Empty title={tr('غير مسجل في أي فصل أو دورة بعد')} icon="info" />
      ) : (
        s.enrollments.map((e) => (
          <section className="t-panel" key={e.id}>
            <div className="t-panel-h">
              <h2>{e.group}</h2>
              <span className="t-num">{formatDate(e.date)}</span>
              {e.status === 'withdrawn' ? (
                <span className="t-badge is-bad">{tr('منسحب')}</span>
              ) : null}
              {e.kind === 'bus' ? (
                <span className="t-badge t-push">{tr('النقل المدرسي')}</span>
              ) : (
                <Link
                  className="t-btn t-btn-ghost t-btn-sm t-push"
                  href={`/school/certificates/${e.id}`}
                >
                  {tr('الشهادة')}
                </Link>
              )}
              {can(access, 'school.fees.view') ? (
                <Link className="t-btn t-btn-ghost t-btn-sm" href={`/school/enrollments/${e.id}`}>
                  {tr('الرسوم والأقساط')}
                </Link>
              ) : null}
            </div>
            <div className="t-panel-b" hidden={e.kind === 'bus'}>
              <p>
                {(Object.keys(MARKS) as Mark[])
                  .map((m) => `${tr(MARKS[m])} ${e.attendance[m] ?? 0}`)
                  .join(' · ')}
              </p>
              {e.scores.length ? (
                <ul>
                  {e.scores.map((x, i) => (
                    <li key={i}>
                      {x.title}:{' '}
                      <span className="t-num" dir="ltr">
                        {x.score} / {x.maxScore}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{tr('لا توجد درجات بعد')}</p>
              )}
            </div>
          </section>
        ))
      )}
    </>
  );
}
