'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { today } from '../../lib/ledger';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import {
  CLN,
  clock,
  minutesOf,
  type Absence,
  type AbsenceMade,
  type Doctor,
  type Schedule,
} from './data';

/** In the order of the server's weekday numbers: 0 is Sunday. */
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const MAX_PERIODS = 50;

interface Period {
  from: string;
  to: string;
}

/** A day may end at midnight, which is written 24:00. */
const endOf = (value: string) => (value === '24:00' ? 1440 : minutesOf(value));
const isPeriod = (p: Period) => {
  const from = minutesOf(p.from);
  const to = endOf(p.to);
  return from !== null && to !== null && from < to;
};

const toWeek = (hours: Schedule['hours']): Period[][] =>
  DAYS.map((_, weekday) =>
    hours
      .filter((h) => h.weekday === weekday)
      .map((h) => ({ from: clock(h.startMinute), to: clock(h.endMinute) })),
  );

/** A doctor's weekly working hours, and the days or hours they are away. */
export function ScheduleDialog({
  doctor,
  editHours,
  editAbsences,
  onClose,
}: {
  doctor: Doctor;
  editHours: boolean;
  editAbsences: boolean;
  onClose: () => void;
}) {
  const found = useLoad(
    () => api<Schedule>(`${CLN}/doctors/${doctor.id}/schedule`),
    doctor.id,
    CLINIC_ERRORS,
  );
  const [edited, setEdited] = useState<Period[][] | null>(null);
  const [copy, setCopy] = useState<{ from: number; to: number[] } | null>(null);
  const [partDay, setPartDay] = useState(false);
  const [absence, setAbsence] = useState({ from: today(), to: today(), start: '', end: '' });
  const [made, setMade] = useState<AbsenceMade | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const week = edited ?? toWeek(found.data?.hours ?? []);
  const count = week.reduce((n, d) => n + d.length, 0);
  const weekOk = week.every((d) => d.every(isPeriod));
  const change = (weekday: number, periods: Period[]) => {
    setSaved(false);
    setEdited(week.map((d, i) => (i === weekday ? periods : d)));
  };

  const start = minutesOf(absence.start);
  const end = endOf(absence.end);
  const absenceOk = partDay
    ? Boolean(absence.from && start !== null && end !== null && start < end)
    : Boolean(absence.from && absence.to && absence.from <= absence.to);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  const saveHours = () =>
    run(async () => {
      await api(`${CLN}/doctors/${doctor.id}/hours`, {
        method: 'PUT',
        body: {
          hours: week.flatMap((periods, weekday) =>
            periods.map((p) => ({
              weekday,
              startMinute: minutesOf(p.from),
              endMinute: endOf(p.to),
            })),
          ),
        },
      });
      setSaved(true);
    });

  const addAbsence = () =>
    run(async () => {
      setMade(null);
      const answer = await api<AbsenceMade>(`${CLN}/doctors/${doctor.id}/absences`, {
        method: 'POST',
        body: partDay
          ? { from: absence.from, to: absence.from, startMinute: start, endMinute: end }
          : { from: absence.from, to: absence.to },
      });
      setMade(answer);
      found.reload();
    });

  const removeAbsence = (id: string) =>
    run(async () => {
      await api(`${CLN}/absences/${id}`, { method: 'DELETE' });
      setMade(null);
      found.reload();
    });

  const applyCopy = () => {
    if (!copy) return;
    setSaved(false);
    setEdited(
      week.map((d, i) => (copy.to.includes(i) ? week[copy.from]!.map((p) => ({ ...p })) : d)),
    );
    setCopy(null);
  };

  const when = (a: Absence) =>
    a.startMinute === null || a.endMinute === null
      ? a.from === a.to
        ? formatDate(a.from)
        : `${formatDate(a.from)} – ${formatDate(a.to)}`
      : `${formatDate(a.from)} · ${clock(a.startMinute)} – ${clock(a.endMinute)}`;

  return (
    <Dialog
      wide
      title={tr('دوام وإجازات {name}', { name: doctor.name })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          {editHours ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || !found.data || !edited || !weekOk}
              onClick={() => void saveHours()}
            >
              {tr('حفظ الدوام')}
            </button>
          ) : null}
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!found.data ? (
        <Pending error={found.error} retry={found.reload} />
      ) : (
        <>
          <h3>{tr('مواعيد العمل الأسبوعية')}</h3>
          {saved ? <Alert tone="info" title={tr('تم الحفظ')} /> : null}
          {count ? null : (
            <p className="t-muted">{tr('لم تُحدَّد مواعيد عمل، ويُقبل الحجز في أي وقت.')}</p>
          )}
          {DAYS.map((name, weekday) => {
            const periods = week[weekday]!;
            if (!editHours) {
              return count ? (
                <p key={name} className="t-row">
                  <b>{tr(name)}</b>
                  {periods.length ? (
                    periods.map((p) => (
                      <span key={p.from} dir="ltr">
                        {p.from} – {p.to}
                      </span>
                    ))
                  ) : (
                    <span className="t-muted">{tr('لا يعمل')}</span>
                  )}
                </p>
              ) : null;
            }
            return (
              <div key={name} role="group" aria-label={tr(name)}>
                <div className="t-row">
                  <b>{tr(name)}</b>
                  <button
                    type="button"
                    className="t-linkbtn t-push"
                    disabled={count >= MAX_PERIODS}
                    onClick={() => change(weekday, [...periods, { from: '', to: '' }])}
                  >
                    {tr('إضافة فترة')}
                  </button>
                  {periods.length && periods.every(isPeriod) ? (
                    <button
                      type="button"
                      className="t-linkbtn"
                      onClick={() => setCopy({ from: weekday, to: [] })}
                    >
                      {tr('نسخ إلى أيام أخرى')}
                    </button>
                  ) : null}
                </div>
                {periods.map((p, i) => (
                  <div key={i} className="t-row" style={{ alignItems: 'end' }}>
                    {(['from', 'to'] as const).map((side) => (
                      <Field
                        key={side}
                        label={side === 'from' ? tr('من الساعة') : tr('إلى الساعة')}
                        placeholder={side === 'from' ? '09:00' : '17:00'}
                        dir="ltr"
                        size={6}
                        value={p[side]}
                        error={
                          p.from && p.to && !isPeriod(p) && side === 'to'
                            ? tr('وقت غير صحيح')
                            : null
                        }
                        onChange={(e) =>
                          change(
                            weekday,
                            periods.map((x, j) =>
                              j === i ? { ...x, [side]: latin(e.target.value) } : x,
                            ),
                          )
                        }
                      />
                    ))}
                    <button
                      type="button"
                      className="t-btn t-btn-sm t-btn-ghost"
                      onClick={() =>
                        change(
                          weekday,
                          periods.filter((_, j) => j !== i),
                        )
                      }
                    >
                      {tr('حذف')}
                    </button>
                  </div>
                ))}
                {copy?.from === weekday ? (
                  <div className="t-row">
                    {DAYS.map((other, i) =>
                      i === weekday ? null : (
                        <label key={other} className="t-check">
                          <input
                            type="checkbox"
                            checked={copy.to.includes(i)}
                            onChange={(e) =>
                              setCopy({
                                from: weekday,
                                to: e.target.checked
                                  ? [...copy.to, i]
                                  : copy.to.filter((x) => x !== i),
                              })
                            }
                          />
                          {tr(other)}
                        </label>
                      ),
                    )}
                    <button
                      type="button"
                      className="t-btn t-btn-sm t-btn-secondary"
                      disabled={
                        !copy.to.length || count + copy.to.length * periods.length > MAX_PERIODS
                      }
                      onClick={applyCopy}
                    >
                      {tr('تطبيق النسخ')}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}

          <h3>{tr('الإجازات والغياب')}</h3>
          {found.data.absences.length ? (
            found.data.absences.map((a) => (
              <p key={a.id} className="t-row">
                <span>{when(a)}</span>
                {editAbsences ? (
                  <button
                    type="button"
                    className="t-btn t-btn-sm t-btn-ghost t-push"
                    disabled={busy}
                    onClick={() => void removeAbsence(a.id)}
                  >
                    {tr('حذف')}
                  </button>
                ) : null}
              </p>
            ))
          ) : (
            <p className="t-muted">{tr('لا توجد إجازات مسجّلة.')}</p>
          )}
          {made?.count ? (
            <Alert tone="warn" title={tr('مواعيد تحتاج إلى تغيير: {n}', { n: made.count })}>
              {tr('لم تُلغَ هذه المواعيد. تواصل مع المرضى وغيّر مواعيدهم من صفحة المواعيد.')}
              {made.affected.map((b) => (
                <span key={b.id} style={{ display: 'block' }}>
                  {formatDate(b.date)}
                  {b.startMinute === null ? '' : ` · ${clock(b.startMinute)}`} · {b.patient.name}
                  {b.patient.phone ? (
                    <>
                      {' · '}
                      <a href={`tel:${b.patient.phone}`} dir="ltr">
                        {b.patient.phone}
                      </a>
                    </>
                  ) : null}
                </span>
              ))}
            </Alert>
          ) : null}
          {editAbsences ? (
            <>
              <label className="t-check">
                <input
                  type="checkbox"
                  checked={partDay}
                  onChange={(e) => setPartDay(e.target.checked)}
                />
                {tr('جزء من يوم')}
              </label>
              <div style={grid}>
                <Field
                  label={partDay ? tr('اليوم') : tr('من تاريخ')}
                  type="date"
                  value={absence.from}
                  onChange={(e) =>
                    setAbsence((a) => ({
                      ...a,
                      from: e.target.value,
                      to: a.to < e.target.value ? e.target.value : a.to,
                    }))
                  }
                />
                {partDay ? (
                  (['start', 'end'] as const).map((side) => (
                    <Field
                      key={side}
                      label={side === 'start' ? tr('من الساعة') : tr('إلى الساعة')}
                      placeholder={side === 'start' ? '12:00' : '14:00'}
                      dir="ltr"
                      value={absence[side]}
                      onChange={(e) => setAbsence((a) => ({ ...a, [side]: latin(e.target.value) }))}
                    />
                  ))
                ) : (
                  <Field
                    label={tr('إلى تاريخ')}
                    type="date"
                    value={absence.to}
                    onChange={(e) => setAbsence((a) => ({ ...a, to: e.target.value }))}
                  />
                )}
              </div>
              <div>
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={busy || !absenceOk}
                  onClick={() => void addAbsence()}
                >
                  {tr('تسجيل الإجازة')}
                </button>
              </div>
            </>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
