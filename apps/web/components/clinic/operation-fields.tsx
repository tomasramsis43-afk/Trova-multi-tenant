'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { grid } from '../purchases/common';
import { Alert, Field, SelectField } from '../ui';
import {
  CLN,
  clock,
  minutesOf,
  type Anesthesia,
  type Doctor,
  type Procedure,
  type Room,
  type Side,
  type TeamMember,
  type TeamRole,
} from './data';
import { ANESTHESIA, operationError, SIDE, TEAM_ROLE } from './operation-labels';

export interface Plan {
  procedureId: string;
  surgeonId: string;
  date: string;
  time: string;
  duration: string;
  roomId: string;
  anesthesia: Anesthesia | '';
  side: Side | '';
  urgent: boolean;
  team: TeamDraft[];
}

export interface TeamDraft {
  role: TeamRole;
  providerId: string;
  name: string;
}

export const teamDrafts = (team: readonly TeamMember[]): TeamDraft[] =>
  team.map((m) => ({
    role: m.role,
    providerId: m.providerId ?? '',
    name: m.providerId ? '' : m.name,
  }));

/** Null while a row names nobody. */
export function teamBody(team: readonly TeamDraft[]) {
  if (team.some((m) => !m.providerId && !m.name.trim())) return null;
  return team.map((m) =>
    m.providerId
      ? { role: m.role, providerId: m.providerId }
      : { role: m.role, name: m.name.trim() },
  );
}

export const emptyPlan = (date: string): Plan => ({
  procedureId: '',
  surgeonId: '',
  date,
  time: '',
  duration: '',
  roomId: '',
  anesthesia: '',
  side: '',
  urgent: false,
  team: [],
});

export const planOf = (o: {
  procedureId: string;
  surgeon: { id: string };
  date: string;
  startMinute: number | null;
  durationMinutes: number | null;
  room: { id: string } | null;
  anesthesia: Anesthesia | null;
  side: Side | null;
  urgent: boolean;
  team: TeamMember[];
}): Plan => ({
  procedureId: o.procedureId,
  surgeonId: o.surgeon.id,
  date: o.date,
  time: o.startMinute === null ? '' : clock(o.startMinute),
  duration: o.durationMinutes === null ? '' : String(o.durationMinutes),
  roomId: o.room?.id ?? '',
  anesthesia: o.anesthesia ?? '',
  side: o.side ?? '',
  urgent: o.urgent,
  team: teamDrafts(o.team),
});

const minutes = (v: string) =>
  /^\d{1,4}$/.test(v) && Number(v) >= 5 && Number(v) <= 1440 ? Number(v) : null;

/** What the server takes; null while something is missing or not readable. */
export function planBody(plan: Plan, needsRoom: boolean, patch: boolean) {
  const startMinute = minutesOf(plan.time);
  const durationMinutes = minutes(plan.duration);
  const team = teamBody(plan.team);
  if (!plan.procedureId || !plan.surgeonId || !plan.date || !team) return null;
  if ((plan.time && startMinute === null) || (plan.duration && durationMinutes === null)) {
    return null;
  }
  if (needsRoom && (!plan.roomId || startMinute === null || durationMinutes === null)) return null;
  // A change writes an emptied field away; a new operation just leaves it out.
  const keep = <T,>(v: T | null | '') => (v === null || v === '' ? (patch ? null : undefined) : v);
  return {
    procedureId: plan.procedureId,
    surgeonId: plan.surgeonId,
    date: plan.date,
    startMinute: keep(startMinute),
    durationMinutes: keep(durationMinutes),
    roomId: keep(plan.roomId),
    anesthesia: keep(plan.anesthesia),
    side: keep(plan.side),
    urgent: plan.urgent,
    ...(patch || team.length ? { team } : {}),
  };
}

export function TeamEditor({
  team,
  doctors,
  onChange,
}: {
  team: TeamDraft[];
  doctors: Doctor[];
  onChange: (team: TeamDraft[]) => void;
}) {
  const set = (i: number, patch: Partial<TeamDraft>) =>
    onChange(team.map((m, at) => (at === i ? { ...m, ...patch } : m)));
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 8 }}>
      <legend className="t-label">{tr('الفريق الجراحي')}</legend>
      {team.map((m, i) => (
        <div key={i} style={{ ...grid, alignItems: 'end' }}>
          <SelectField
            label={tr('الدور في الفريق')}
            value={m.role}
            onChange={(e) => set(i, { role: e.target.value as TeamRole })}
          >
            {(Object.keys(TEAM_ROLE) as TeamRole[]).map((r) => (
              <option key={r} value={r}>
                {tr(TEAM_ROLE[r])}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={tr('العضو')}
            value={m.providerId}
            onChange={(e) => set(i, { providerId: e.target.value, name: '' })}
          >
            <option value="">{tr('من خارج أطباء المنشأة')}</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </SelectField>
          {m.providerId ? null : (
            <Field
              label={tr('اسم العضو')}
              maxLength={160}
              value={m.name}
              onChange={(e) => set(i, { name: e.target.value })}
            />
          )}
          <button
            type="button"
            className="t-linkbtn"
            onClick={() => onChange(team.filter((_, at) => at !== i))}
          >
            {tr('حذف العضو')}
          </button>
        </div>
      ))}
      <button
        type="button"
        className="t-btn t-btn-ghost"
        style={{ justifySelf: 'start' }}
        onClick={() => onChange([...team, { role: 'assistant', providerId: '', name: '' }])}
      >
        {tr('إضافة عضو')}
      </button>
    </fieldset>
  );
}

export function PlanFields({
  plan,
  onChange,
  procedures,
  doctors,
  rooms,
}: {
  plan: Plan;
  onChange: (plan: Plan) => void;
  procedures: Procedure[];
  doctors: Doctor[];
  /** The active rooms of the stay's branch; none: the branch schedules without rooms. */
  rooms: Room[];
}) {
  const set = (patch: Partial<Plan>) => onChange({ ...plan, ...patch });
  const room = rooms.find((r) => r.id === plan.roomId);
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={grid}>
        <SelectField
          label={tr('العملية')}
          value={plan.procedureId}
          onChange={(e) => set({ procedureId: e.target.value })}
        >
          <option value="">{tr('اختر')}</option>
          {procedures.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('الجرّاح')}
          value={plan.surgeonId}
          onChange={(e) => set({ surgeonId: e.target.value })}
        >
          <option value="">{tr('اختر الطبيب')}</option>
          {doctors.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('اليوم')}
          type="date"
          value={plan.date}
          onChange={(e) => set({ date: e.target.value })}
        />
        <Field
          label={tr('الساعة')}
          placeholder="10:30"
          dir="ltr"
          value={plan.time}
          error={plan.time && minutesOf(plan.time) === null ? tr('اكتبها هكذا: 14:30') : null}
          onChange={(e) => set({ time: latin(e.target.value) })}
        />
        {rooms.length ? (
          <SelectField
            label={tr('غرفة العمليات')}
            value={plan.roomId}
            onChange={(e) => set({ roomId: e.target.value })}
          >
            <option value="">{tr('اختر')}</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.outOfServiceNote === null ? '' : ` (${tr('خارج الخدمة')})`}
              </option>
            ))}
          </SelectField>
        ) : null}
        <Field
          label={tr('المدة بالدقائق')}
          inputMode="numeric"
          dir="ltr"
          value={plan.duration}
          error={
            plan.duration && minutes(plan.duration) === null ? tr('من 5 إلى 1440 دقيقة') : null
          }
          onChange={(e) => set({ duration: latin(e.target.value) })}
        />
        <SelectField
          label={tr('نوع التخدير')}
          value={plan.anesthesia}
          onChange={(e) => set({ anesthesia: e.target.value as Anesthesia | '' })}
        >
          <option value="">{tr('لم يُحدَّد')}</option>
          {(Object.keys(ANESTHESIA) as Anesthesia[]).map((k) => (
            <option key={k} value={k}>
              {tr(ANESTHESIA[k])}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('جانب العملية')}
          value={plan.side}
          onChange={(e) => set({ side: e.target.value as Side | '' })}
        >
          <option value="">{tr('لم يُحدَّد')}</option>
          {(Object.keys(SIDE) as Side[]).map((k) => (
            <option key={k} value={k}>
              {tr(SIDE[k])}
            </option>
          ))}
        </SelectField>
      </div>
      {room?.outOfServiceNote ? (
        <Alert tone="warn" title={`${tr('خارج الخدمة')}: ${room.outOfServiceNote}`} />
      ) : null}
      <label className="t-row" style={{ gap: 8 }}>
        <input
          type="checkbox"
          checked={plan.urgent}
          onChange={(e) => set({ urgent: e.target.checked })}
        />
        <span>{tr('عملية عاجلة')}</span>
      </label>
      <TeamEditor team={plan.team} doctors={doctors} onChange={(team) => set({ team })} />
    </div>
  );
}

/**
 * Sends a new plan or a change of one. The surgeon's own appointments are shown first and
 * sent again with `ack` once the user accepts them.
 */
export function usePlanSend() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appointments, setAppointments] = useState(false);
  async function run(
    path: string,
    method: 'POST' | 'PATCH',
    body: object,
    ack = false,
  ): Promise<boolean> {
    setBusy(true);
    setError(null);
    setAppointments(false);
    try {
      await api(`${CLN}/${path}`, { method, body: { ...body, ...(ack ? { ack } : {}) } });
      setBusy(false);
      return true;
    } catch (err) {
      setError(operationError(err));
      setAppointments(err instanceof ApiError && err.code === 'SURGEON_HAS_APPOINTMENTS');
      setBusy(false);
      return false;
    }
  }
  /** Another plan is another set of appointments: what was shown no longer counts. */
  const changed = () => setAppointments(false);
  return { busy, error, appointments, run, changed };
}
