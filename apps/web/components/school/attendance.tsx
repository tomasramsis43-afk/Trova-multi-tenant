'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { SCHOOL_ERRORS } from '../../lib/messages/school';
import { latin } from '../inventory/common';
import { Pending, useLoad } from '../purchases/common';
import { Alert, Empty, Field, SelectField } from '../ui';
import { MARKS, SCHOOL, type Grades, type Subject, type Mark, type Sheet } from './data';
import { useSave } from './dialogs';

/** The day's register: everyone starts present, and one tap changes it. */
export function Attendance({ groupId, writable }: { groupId: string; writable: boolean }) {
  const [date, setDate] = useState(today());
  const sheet = useLoad(
    () => api<Sheet>(`${SCHOOL}/groups/${groupId}/attendance?date=${date}`),
    date,
    SCHOOL_ERRORS,
  );
  return (
    <section className="t-panel t-panel-b">
      <Field
        label={tr('اليوم')}
        type="date"
        max={today()}
        value={date}
        onChange={(e) => setDate(e.target.value || today())}
      />
      {!sheet.data ? (
        <Pending error={sheet.error} retry={sheet.reload} />
      ) : sheet.data.date !== date ? (
        // Never show one day's marks under another's date.
        <Pending error={sheet.error} retry={sheet.reload} />
      ) : sheet.data.students.length === 0 ? (
        <Empty title={tr('لا يوجد مسجلون في هذا اليوم')} icon="info" />
      ) : (
        // A new form for each day, so its marks start from what that day holds.
        <Register
          key={`${sheet.data.date}:${sheet.data.students.map((x) => x.status).join()}`}
          groupId={groupId}
          sheet={sheet.data}
          writable={writable}
          onSaved={sheet.reload}
        />
      )}
    </section>
  );
}

function Register({
  groupId,
  sheet,
  writable,
  onSaved,
}: {
  groupId: string;
  sheet: Sheet;
  writable: boolean;
  onSaved: () => void;
}) {
  const [marks, setMarks] = useState<Record<string, Mark>>(() =>
    Object.fromEntries(sheet.students.map((s) => [s.enrollmentId, s.status ?? 'present'])),
  );
  const [done, setDone] = useState(sheet.students.every((s) => s.status !== null));
  const { busy, error, save } = useSave(() => {
    setDone(true);
    onSaved();
  });
  return (
    <>
      {error ? <Alert tone="bad" title={error} /> : null}
      <ul>
        {sheet.students.map((s) => (
          <li key={s.enrollmentId} className="t-row">
            <span>{s.student}</span>
            <span className="t-row t-push" role="group" aria-label={s.student}>
              {(Object.keys(MARKS) as Mark[]).map((m) => (
                <button
                  type="button"
                  key={m}
                  disabled={!writable}
                  aria-pressed={marks[s.enrollmentId] === m}
                  className={`t-btn t-btn-sm ${marks[s.enrollmentId] === m ? 't-btn-secondary' : 't-btn-ghost'}`}
                  onClick={() => {
                    setDone(false);
                    setMarks({ ...marks, [s.enrollmentId]: m });
                  }}
                >
                  {tr(MARKS[m])}
                </button>
              ))}
            </span>
          </li>
        ))}
      </ul>
      {writable ? (
        <button
          type="button"
          className="t-btn t-btn-primary"
          disabled={busy || done}
          onClick={() =>
            void save(() =>
              api(`${SCHOOL}/groups/${groupId}/attendance`, {
                method: 'PUT',
                body: {
                  date: sheet.date,
                  marks: sheet.students.map((s) => ({
                    enrollmentId: s.enrollmentId,
                    status: marks[s.enrollmentId],
                    was: s.status,
                  })),
                },
              }),
            )
          }
        >
          {done ? tr('سُجِّل') : tr('تسجيل الحضور')}
        </button>
      ) : null}
    </>
  );
}

const MARK = /^\d{1,4}(\.\d{1,2})?$/;

/** Assessments of the class and each student's score in one of them. */
export function GradesPanel({ groupId, writable }: { groupId: string; writable: boolean }) {
  const [chosen, setChosen] = useState('');
  const [title, setTitle] = useState('');
  const [max, setMax] = useState('100');
  const [subject, setSubject] = useState('');
  const subjects = useLoad(() => api<Subject[]>(`${SCHOOL}/subjects`), '', SCHOOL_ERRORS);
  const data = useLoad(
    () => api<Grades>(`${SCHOOL}/groups/${groupId}/grades`),
    groupId,
    SCHOOL_ERRORS,
  );
  const { busy, error, save } = useSave(() => {
    setTitle('');
    data.reload();
  });
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const g = data.data;
  const current = g.assessments.find((a) => a.id === chosen) ?? g.assessments.at(-1);
  const limit = latin(max);
  return (
    <section className="t-panel t-panel-b">
      {error ? <Alert tone="bad" title={error} /> : null}
      {writable ? (
        <div className="t-row">
          <Field
            label={tr('اختبار أو تقييم جديد')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          {subjects.data?.length ? (
            <SelectField
              label={tr('المادة (اختياري)')}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            >
              <option value="">—</option>
              {subjects.data
                .filter((s) => s.isActive)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </SelectField>
          ) : null}
          <Field
            label={tr('من')}
            inputMode="decimal"
            value={max}
            onChange={(e) => setMax(e.target.value)}
          />
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy || !title.trim() || !MARK.test(limit) || Number(limit) <= 0}
            onClick={() =>
              void save(() =>
                api<{ id: string }>(`${SCHOOL}/groups/${groupId}/assessments`, {
                  method: 'POST',
                  body: { title: title.trim(), maxScore: limit, subjectId: subject || null },
                }).then((r) => setChosen(r.id)),
              )
            }
          >
            {tr('إضافة')}
          </button>
        </div>
      ) : null}
      {!current ? (
        <Empty title={tr('لا توجد تقييمات بعد')} icon="info" />
      ) : (
        <>
          <div className="t-row" role="group" aria-label={tr('التقييم')}>
            {g.assessments.map((a) => (
              <button
                type="button"
                key={a.id}
                aria-pressed={a.id === current.id}
                className={`t-btn t-btn-sm ${a.id === current.id ? 't-btn-secondary' : 't-btn-ghost'}`}
                onClick={() => setChosen(a.id)}
              >
                {a.subject ? `${a.subject}: ${a.title}` : a.title}
              </button>
            ))}
          </div>
          <Scores
            key={current.id}
            assessment={current}
            students={g.students}
            writable={writable}
            onSaved={data.reload}
          />
        </>
      )}
    </section>
  );
}

function Scores({
  assessment,
  students,
  writable,
  onSaved,
}: {
  assessment: Grades['assessments'][number];
  students: Grades['students'];
  writable: boolean;
  onSaved: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(students.map((s) => [s.enrollmentId, s.scores[assessment.id] ?? ''])),
  );
  const { busy, error, save } = useSave(onSaved);
  const valid = Object.values(values).every((v) => {
    const n = latin(v);
    return n === '' || (MARK.test(n) && Number(n) <= Number(assessment.maxScore));
  });
  const changed = students.filter(
    (s) => latin(values[s.enrollmentId] ?? '') !== (s.scores[assessment.id] ?? ''),
  );
  return (
    <>
      {error ? <Alert tone="bad" title={error} /> : null}
      {students.map((s) => (
        <Field
          key={s.enrollmentId}
          label={`${s.student} (${tr('من')} ${assessment.maxScore})`}
          inputMode="decimal"
          disabled={!writable}
          value={values[s.enrollmentId] ?? ''}
          onChange={(e) => setValues({ ...values, [s.enrollmentId]: e.target.value })}
        />
      ))}
      {writable && students.length ? (
        <button
          type="button"
          className="t-btn t-btn-primary"
          disabled={busy || !valid || changed.length === 0}
          onClick={() =>
            void save(() =>
              api(`${SCHOOL}/assessments/${assessment.id}/scores`, {
                method: 'PUT',
                body: {
                  // Only what was changed, so another's marks stay.
                  scores: changed.map((s) => ({
                    enrollmentId: s.enrollmentId,
                    score: latin(values[s.enrollmentId] ?? '') || null,
                  })),
                },
              }),
            )
          }
        >
          {tr('حفظ الدرجات')}
        </button>
      ) : null}
    </>
  );
}
