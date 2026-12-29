'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { errorText, useLoad } from '../purchases/common';
import { Alert, Field, Loading } from '../ui';
import { CLN, clock, minutesOf, type Slots } from './data';

/**
 * The time of a booking: free slots for a doctor who has working hours, a typed time otherwise.
 * `except` is the booking being moved, whose own time counts as free.
 */
export function useSlotTime(doctorId: string, day: string, except?: string) {
  const key = `${doctorId}:${day}`;
  const [typed, setTyped] = useState('');
  // What was chosen is tied to the doctor and day it was chosen for.
  const [slot, setSlot] = useState<{ key: string; minute: number } | null>(null);
  const [otherFor, setOtherFor] = useState('');
  const [outsideFor, setOutsideFor] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const found = useLoad(
    async () => {
      if (!doctorId || !day) return null;
      const extra = except ? `&except=${except}` : '';
      try {
        const info = await api<Slots>(`${CLN}/doctors/${doctorId}/slots?date=${day}${extra}`);
        return { key, info, failed: null };
      } catch (err) {
        return { key, info: null, failed: errorText(err, CLINIC_ERRORS) };
      }
    },
    `${key}:${except ?? ''}`,
    CLINIC_ERRORS,
  );
  // An answer for an earlier doctor or day is not shown for this one.
  const answer = found.data?.key === key ? found.data : null;
  const info = answer?.info ?? null;
  const loading = Boolean(doctorId && day) && !answer;
  const scheduled = Boolean(info?.scheduled);
  const typing = !scheduled || otherFor === key;
  const picked = slot?.key === key && info?.slots.includes(slot.minute) ? slot.minute : null;
  const minute = loading ? null : typing ? minutesOf(typed) : picked;
  const refused = minute !== null && outsideFor === `${key}:${minute}`;

  return {
    minute,
    /** True only once the server said the time is outside the hours and the desk ticked it. */
    outsideHours: refused && confirmed,
    ready: minute !== null && (!refused || confirmed),
    /** Call with what the server refused, to ask for confirmation or show what is left. */
    refused(err: unknown): void {
      if (!(err instanceof ApiError)) return;
      if (err.code === 'OUTSIDE_HOURS') {
        setOutsideFor(`${key}:${minute}`);
        setConfirmed(false);
      }
      if (['SLOT_TAKEN', 'PROVIDER_AWAY', 'OUTSIDE_HOURS'].includes(err.code)) found.reload();
      if (err.code === 'SLOT_TAKEN') setSlot(null);
    },
    view(onDay: (day: string) => void) {
      if (loading) return <Loading />;
      return (
        <>
          {answer?.failed ? <Alert tone="bad" title={answer.failed} /> : null}
          {info?.away ? <Alert tone="warn" title={tr('الطبيب في إجازة هذا اليوم')} /> : null}
          {typing ? (
            <Field
              label={tr('الساعة')}
              placeholder="10:30"
              dir="ltr"
              value={typed}
              error={typed && minutesOf(typed) === null ? tr('اكتبها هكذا: 14:30') : null}
              onChange={(e) => setTyped(latin(e.target.value))}
            />
          ) : info!.slots.length ? (
            <div className="t-field" role="group" aria-label={tr('الأوقات المتاحة')}>
              <span className="t-label">{tr('الأوقات المتاحة')}</span>
              <div className="t-row">
                {info!.slots.map((s) => (
                  <button
                    key={s}
                    type="button"
                    dir="ltr"
                    className={`t-btn t-btn-sm ${s === picked ? 't-btn-primary' : 't-btn-secondary'}`}
                    aria-pressed={s === picked}
                    onClick={() => setSlot({ key, minute: s })}
                  >
                    {clock(s)}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="t-row">
              <span className="t-muted">{tr('لا توجد أوقات متاحة في هذا اليوم')}</span>
              {info!.next ? (
                <button
                  type="button"
                  className="t-btn t-btn-sm t-btn-secondary"
                  onClick={() => onDay(info!.next!)}
                >
                  {tr('أقرب يوم متاح: {date}', { date: formatDate(info!.next) })}
                </button>
              ) : null}
            </div>
          )}
          {scheduled ? (
            <button
              type="button"
              className="t-linkbtn"
              style={{ alignSelf: 'start', justifySelf: 'start' }}
              onClick={() => setOtherFor(typing ? '' : key)}
            >
              {typing ? tr('العودة إلى الأوقات المتاحة') : tr('وقت آخر')}
            </button>
          ) : null}
          {refused ? (
            <label className="t-check">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              {tr('أؤكد الحجز خارج مواعيد عمل الطبيب')}
            </label>
          ) : null}
        </>
      );
    },
  };
}
