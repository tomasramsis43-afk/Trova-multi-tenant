'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { useSession } from '../../lib/session';
import { DialogButtons } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { SCHOOL, WEEKDAYS, words, type GroupRow, type Subject, type Teachers } from './data';
import { useSave } from './dialogs';

export function PeriodDialog({
  groups,
  groupId,
  subjects,
  teachers,
  onClose,
  onSaved,
}: {
  groups: GroupRow[];
  groupId: string;
  subjects: Subject[];
  teachers: Teachers['teachers'];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const w = words(access.company.sector);
  const [group, setGroup] = useState(groups.some((g) => g.id === groupId) ? groupId : '');
  const [subject, setSubject] = useState('');
  const [teacher, setTeacher] = useState('');
  const [weekday, setDay] = useState('0');
  const [starts, setStarts] = useState('08:00');
  const [ends, setEnds] = useState('08:45');
  const [room, setRoom] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const valid = group !== '' && subject !== '' && starts !== '' && ends > starts;

  return (
    <Dialog
      title={tr('حصة جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${SCHOOL}/groups/${group}/periods`, {
                method: 'POST',
                body: {
                  subjectId: subject,
                  teacherId: teacher || null,
                  weekday: Number(weekday),
                  starts,
                  ends,
                  room: room.trim() || null,
                },
              }),
            )
          }
          disabled={busy || !valid}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {subjects.length === 0 ? (
        <p>
          <Link href="/school/teachers">{tr('أضف المواد أولًا')}</Link>
        </p>
      ) : null}
      <SelectField label={tr(w.group)} value={group} onChange={(e) => setGroup(e.target.value)}>
        <option value="">{tr('اختر')}</option>
        {groups.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
      </SelectField>
      <SelectField
        label={tr('المادة')}
        value={subject}
        onChange={(e) => setSubject(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        {subjects.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </SelectField>
      <SelectField label={tr('اليوم')} value={weekday} onChange={(e) => setDay(e.target.value)}>
        {WEEKDAYS.map((name, day) => (
          <option key={name} value={day}>
            {tr(name)}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('من الساعة')}
        type="time"
        value={starts}
        onChange={(e) => setStarts(e.target.value)}
      />
      <Field
        label={tr('إلى الساعة')}
        type="time"
        value={ends}
        onChange={(e) => setEnds(e.target.value)}
      />
      <SelectField
        label={tr(w.periodTeacher)}
        value={teacher}
        onChange={(e) => setTeacher(e.target.value)}
      >
        <option value="">—</option>
        {teachers.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('القاعة (اختياري)')}
        value={room}
        onChange={(e) => setRoom(e.target.value)}
      />
    </Dialog>
  );
}
