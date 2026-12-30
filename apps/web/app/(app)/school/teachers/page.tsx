'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  SCHOOL,
  words,
  type Settings,
  type Subject,
  type Teachers,
} from '../../../../components/school/data';
import { useSave } from '../../../../components/school/dialogs';
import { latin } from '../../../../components/inventory/common';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../lib/messages/school';
import { canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

/** The school's subjects and teachers. A teacher linked to a user sees only their own classes. */
export default function StaffPage() {
  const { access } = useSession();
  const w = words(access.company.sector);
  // Subjects and teachers are the whole company's, so a branch's role does not change them.
  const manage = access.subscription.writable && canCompany(access, 'school.students.manage');
  const [subject, setSubject] = useState('');
  const [name, setName] = useState('');
  const data = useLoad(
    async () => ({
      subjects: await api<Subject[]>(`${SCHOOL}/subjects`),
      staff: await api<Teachers>(`${SCHOOL}/teachers`),
      settings: await api<Settings>(`${SCHOOL}/settings`),
    }),
    '',
    SCHOOL_ERRORS,
  );
  const { busy, error, save } = useSave(() => {
    setSubject('');
    setName('');
    data.reload();
  });
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { subjects, staff, settings } = data.data;
  const patch = (path: string, body: object) =>
    void save(() => api(`${SCHOOL}/${path}`, { method: 'PATCH', body }));
  const add = (path: string, body: object) =>
    void save(() => api(`${SCHOOL}/${path}`, { method: 'POST', body }));
  const taken = new Set(staff.teachers.map((t) => t.userId));

  return (
    <>
      <div className="t-ph">
        <h1>{tr(w.staff)}</h1>
        <div className="t-row t-push">
          <Link href="/school/timetable" className="t-btn t-btn-ghost">
            {tr('جدول الحصص')}
          </Link>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <h2>{tr('المواد')}</h2>
        </div>
        <div className="t-panel-b">
          {manage ? (
            <div className="t-row">
              <Field
                label={tr('مادة جديدة')}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
              />
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy || !subject.trim()}
                onClick={() => add('subjects', { name: subject.trim() })}
              >
                {tr('إضافة')}
              </button>
            </div>
          ) : null}
          {subjects.length === 0 ? (
            <Empty title={tr('لا توجد مواد بعد')} icon="info" />
          ) : (
            <ul>
              {subjects.map((s) => (
                <li key={s.id} className="t-row">
                  <span>{s.name}</span>
                  {!s.isActive ? <span className="t-badge">{tr('متوقف')}</span> : null}
                  {manage ? (
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm t-push"
                      disabled={busy}
                      onClick={() => patch(`subjects/${s.id}`, { isActive: !s.isActive })}
                    >
                      {s.isActive ? tr('إيقاف') : tr('تفعيل')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
      <section className="t-panel">
        <div className="t-panel-h">
          <h2>{tr(w.teachers)}</h2>
        </div>
        <div className="t-panel-b">
          {manage ? (
            <>
              <p>{tr('من يُربط بمستخدم يرى فصوله وحدها عند دخوله بحسابه.')}</p>
              <div className="t-row">
                <Field
                  label={tr(w.teacherName)}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={busy || !name.trim()}
                  onClick={() => add('teachers', { name: name.trim() })}
                >
                  {tr('إضافة')}
                </button>
              </div>
            </>
          ) : null}
          {staff.teachers.length === 0 ? (
            <Empty title={tr('لا يوجد شيء هنا بعد')} icon="info" />
          ) : (
            <ul>
              {staff.teachers.map((t) => (
                <li key={t.id} className="t-row">
                  <span>{t.name}</span>
                  {!t.isActive ? <span className="t-badge">{tr('متوقف')}</span> : null}
                  {manage ? (
                    <>
                      <SelectField
                        label={tr('المستخدم')}
                        value={t.userId ?? ''}
                        disabled={busy}
                        onChange={(e) =>
                          patch(`teachers/${t.id}`, { userId: e.target.value || null })
                        }
                      >
                        <option value="">{tr('بلا حساب دخول')}</option>
                        {t.userId && !staff.members.some((m) => m.userId === t.userId) ? (
                          <option value={t.userId}>{t.user}</option>
                        ) : null}
                        {staff.members
                          .filter((m) => m.userId === t.userId || !taken.has(m.userId))
                          .map((m) => (
                            <option key={m.userId} value={m.userId}>
                              {m.email}
                            </option>
                          ))}
                      </SelectField>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm t-push"
                        disabled={busy}
                        onClick={() => patch(`teachers/${t.id}`, { isActive: !t.isActive })}
                      >
                        {t.isActive ? tr('إيقاف') : tr('تفعيل')}
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
      <SettingsPanel settings={settings} manage={manage} onSaved={data.reload} />
    </>
  );
}

const GRADE_FIELDS = [
  ['excellentFrom', 'ممتاز من (%)'],
  ['veryGoodFrom', 'جيد جدًا من (%)'],
  ['goodFrom', 'جيد من (%)'],
  ['passFrom', 'مقبول من (%)'],
] as const;

/** The sibling discount and the lowest percentage of each mark name on certificates. */
function SettingsPanel({
  settings,
  manage,
  onSaved,
}: {
  settings: Settings;
  manage: boolean;
  onSaved: () => void;
}) {
  const [discount, setDiscount] = useState(String(Number(settings.siblingDiscount)));
  const [grades, setGrades] = useState<Record<string, string>>(() =>
    Object.fromEntries(GRADE_FIELDS.map(([k]) => [k, String(settings[k])])),
  );
  const { busy, error, save } = useSave(onSaved);
  const off = latin(discount);
  const values = GRADE_FIELDS.map(([k]) => Number(latin(grades[k] ?? '')));
  const valid =
    /^\d{1,3}(\.\d{1,2})?$/.test(off) &&
    Number(off) <= 100 &&
    values.every((v, i) => Number.isInteger(v) && v >= 1 && v <= 100 && (!i || v < values[i - 1]!));
  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2>{tr('خصم الإخوة والتقديرات')}</h2>
      </div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        <Field
          label={tr('خصم الأخ الثاني وما بعده (%)')}
          inputMode="decimal"
          disabled={!manage}
          value={discount}
          onChange={(e) => setDiscount(e.target.value)}
        />
        {GRADE_FIELDS.map(([key, label]) => (
          <Field
            key={key}
            label={tr(label)}
            inputMode="numeric"
            disabled={!manage}
            value={grades[key] ?? ''}
            onChange={(e) => setGrades({ ...grades, [key]: e.target.value })}
          />
        ))}
        {manage ? (
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !valid}
            onClick={() =>
              void save(() =>
                api(`${SCHOOL}/settings`, {
                  method: 'PUT',
                  body: {
                    siblingDiscount: off,
                    ...Object.fromEntries(GRADE_FIELDS.map(([k], i) => [k, values[i]])),
                  },
                }),
              )
            }
          >
            {tr('حفظ')}
          </button>
        ) : null}
      </div>
    </section>
  );
}
