'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import {
  CLN,
  useClinicAccess,
  type OperationBoard,
  type OperationCard,
  type Room,
} from '../../../../components/clinic/data';
import {
  ANESTHESIA,
  OPERATION_STATUS,
  SIDE,
  timeRange,
} from '../../../../components/clinic/operation-labels';
import { latin } from '../../../../components/inventory/common';
import {
  DialogButtons,
  errorText,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';

const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The day's operations room by room, and the rooms themselves for whoever sets them up. */
export default function OperationsPage() {
  const { may, writable } = useClinicAccess();
  const asked = useSearchParams().get('date');
  const [date, setDate] = useState(asked ?? today());
  const [branch, setBranch] = useState('');
  const sees = may('inpatient.manage') || may('records.view') || may('billing.collect');
  const board = useLoad(
    () =>
      sees
        ? api<OperationBoard>(
            `${CLN}/operations?date=${date}${branch ? `&branchId=${branch}` : ''}`,
          )
        : Promise.resolve(null),
    `${date}:${branch}:${sees}`,
    CLINIC_ERRORS,
  );
  const rooms = useLoad(() => api<Room[]>(`${CLN}/operating-rooms`), '', CLINIC_ERRORS);
  const [edit, setEdit] = useState<Room | 'new' | null>(null);
  const branches = [...new Map((rooms.data ?? []).map((r) => [r.branch.id, r.branch.name]))];
  const setup = may('setup.manage') && writable;
  const day = board.data;
  return (
    <>
      <div className="t-ph">
        <h1>{tr('العمليات الجراحية')}</h1>
      </div>
      {sees ? (
        <>
          <div className="t-row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'end' }}>
            <button
              type="button"
              className="t-btn t-btn-ghost"
              onClick={() => setDate(shift(date, -1))}
            >
              {tr('اليوم السابق')}
            </button>
            <Field
              label={tr('اليوم')}
              type="date"
              value={date}
              onChange={(e) => e.target.value && setDate(e.target.value)}
            />
            <button
              type="button"
              className="t-btn t-btn-ghost"
              onClick={() => setDate(shift(date, 1))}
            >
              {tr('اليوم التالي')}
            </button>
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setDate(today())}>
              {tr('اليوم الحالي')}
            </button>
            {branches.length > 1 ? (
              <SelectField
                label={tr('الفرع')}
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
              >
                <option value="">{tr('كل الفروع')}</option>
                {branches.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </SelectField>
            ) : null}
          </div>
          {!day ? (
            <Pending error={board.error} retry={board.reload} />
          ) : (
            <div style={{ display: 'grid', gap: 16, marginTop: 12 }}>
              {day.rooms.map((room) => (
                <Section
                  key={room.id}
                  id={room.id}
                  title={`${room.name} · ${room.branch.name}`}
                  note={room.outOfServiceNote}
                  operations={room.operations}
                  date={day.date}
                />
              ))}
              {day.unassigned.length ? (
                <Section
                  id="none"
                  title={tr('بدون غرفة عمليات')}
                  note={null}
                  operations={day.unassigned}
                  date={day.date}
                />
              ) : null}
              {!day.rooms.length && !day.unassigned.length ? (
                <Empty title={tr('لا توجد عمليات جراحية في هذا اليوم')}>
                  {tr('تُجدول العملية من ملف المريض في القسم الداخلي.')}
                </Empty>
              ) : null}
            </div>
          )}
        </>
      ) : null}

      {may('setup.manage') ? (
        <section className="t-panel" aria-labelledby="h-rooms" style={{ marginTop: 16 }}>
          <div className="t-panel-h">
            <h2 id="h-rooms">{tr('غرف العمليات')}</h2>
            {setup ? (
              <button
                type="button"
                className="t-btn t-btn-ghost t-push"
                onClick={() => setEdit('new')}
              >
                {tr('غرفة جديدة')}
              </button>
            ) : null}
          </div>
          {!rooms.data ? (
            <Pending error={rooms.error} retry={rooms.reload} />
          ) : rooms.data.length ? (
            <div className="t-panel-b">
              <ul>
                {rooms.data.map((r) => (
                  <li key={r.id}>
                    <b>{r.name}</b>{' '}
                    <span className="t-muted">
                      {r.branch.name} ·{' '}
                      {tr('تنظيف بين العمليات: {n} دقيقة', { n: r.turnoverMinutes })}
                    </span>{' '}
                    {r.isActive ? null : <span className="t-badge is-bad">{tr('موقوفة')}</span>}{' '}
                    {r.outOfServiceNote === null ? null : (
                      <span className="t-badge is-warn">{tr('خارج الخدمة')}</span>
                    )}{' '}
                    {setup ? (
                      <button type="button" className="t-linkbtn" onClick={() => setEdit(r)}>
                        {tr('تعديل')}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="t-panel-b t-muted">
              {tr('لا توجد غرف عمليات. بدونها تُجدول العمليات دون حجز غرفة.')}
            </p>
          )}
        </section>
      ) : null}
      {edit ? (
        <RoomDialog
          room={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            rooms.reload();
            board.reload();
          }}
        />
      ) : null}
    </>
  );
}

function Section({
  id,
  title,
  note,
  operations,
  date,
}: {
  id: string;
  title: string;
  note: string | null;
  operations: OperationCard[];
  date: string;
}) {
  return (
    <section className="t-panel" aria-labelledby={`room-${id}`}>
      <div className="t-panel-h">
        <h2 id={`room-${id}`}>{title}</h2>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
        {note === null ? null : <Alert tone="warn" title={`${tr('خارج الخدمة')}: ${note}`} />}
        {operations.length ? (
          operations.map((o) => <Card key={o.id} o={o} date={date} />)
        ) : (
          <p className="t-muted">{tr('لا توجد عمليات جراحية')}</p>
        )}
      </div>
    </section>
  );
}

function Card({ o, date }: { o: OperationCard; date: string }) {
  const { may } = useClinicAccess();
  const m = o.medical;
  const body = (
    <span style={{ display: 'grid', gap: 2 }}>
      <span>
        <b>
          <bdi>{timeRange(o.startMinute, o.durationMinutes) || tr('بدون وقت محدد')}</bdi>
        </b>{' '}
        <span className={`t-badge ${OPERATION_STATUS[o.status].tone}`}>
          {tr(OPERATION_STATUS[o.status].text)}
        </span>{' '}
        {m?.urgent ? <span className="t-badge is-bad">{tr('عاجلة')}</span> : null}{' '}
        {o.date === date ? null : (
          <span className="t-muted">
            {tr('بدأت يوم')} <bdi>{formatDate(o.date)}</bdi>
          </span>
        )}
      </span>
      {m ? (
        <span>
          {m.name}
          {m.side && m.side !== 'na' ? ` · ${tr(SIDE[m.side])}` : ''}
          {m.anesthesia ? ` · ${tr(ANESTHESIA[m.anesthesia])}` : ''}
        </span>
      ) : null}
      <span className="t-muted">
        {o.patient} · <bdi>{o.fileNo}</bdi> · {tr('الجرّاح')}: {o.surgeon}
      </span>
    </span>
  );
  return may('records.view') && m ? (
    <Link href={`/clinic/operations/${o.id}`} className="t-panel" style={{ padding: 12 }}>
      {body}
    </Link>
  ) : (
    <div className="t-panel" style={{ padding: 12 }}>
      {body}
    </div>
  );
}

function RoomDialog({
  room,
  onClose,
  onSaved,
}: {
  room: Room | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const branches = useLoad(
    () => api<{ id: string; nameAr: string; isActive: boolean }[]>('/v1/branches'),
    '',
    CLINIC_ERRORS,
  );
  const [branchId, setBranchId] = useState('');
  const [name, setName] = useState(room?.name ?? '');
  const [turnover, setTurnover] = useState(String(room?.turnoverMinutes ?? 0));
  const [active, setActive] = useState(room?.isActive ?? true);
  const [out, setOut] = useState(room ? room.outOfServiceNote !== null : false);
  const [note, setNote] = useState(room?.outOfServiceNote ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = branches.data?.filter((b) => b.isActive) ?? [];
  const branch = branchId || (open.length === 1 ? open[0]!.id : '');
  const minutes = /^\d{1,3}$/.test(turnover) && Number(turnover) <= 240 ? Number(turnover) : null;

  async function save() {
    setBusy(true);
    setError(null);
    const common = { name: name.trim(), turnoverMinutes: minutes };
    try {
      await api(room ? `${CLN}/operating-rooms/${room.id}` : `${CLN}/operating-rooms`, {
        method: room ? 'PATCH' : 'POST',
        body: room
          ? { ...common, isActive: active, outOfServiceNote: out ? note.trim() : null }
          : { ...common, branchId: branch },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={room ? tr('تعديل غرفة العمليات') : tr('غرفة عمليات جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={
            busy || !name.trim() || minutes === null || (!room && !branch) || (out && !note.trim())
          }
          onSave={() => void save()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {room ? null : (
        <SelectField
          label={tr('الفرع')}
          value={branch}
          onChange={(e) => setBranchId(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {open.map((b) => (
            <option key={b.id} value={b.id}>
              {b.nameAr}
            </option>
          ))}
        </SelectField>
      )}
      <Field
        label={tr('اسم الغرفة')}
        maxLength={100}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={tr('دقائق التنظيف بين العمليات')}
        inputMode="numeric"
        dir="ltr"
        value={turnover}
        error={minutes === null ? tr('من 0 إلى 240 دقيقة') : null}
        onChange={(e) => setTurnover(latin(e.target.value))}
      />
      {room ? (
        <>
          <label className="t-row" style={{ gap: 8 }}>
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span>{tr('الغرفة مفعّلة')}</span>
          </label>
          <label className="t-row" style={{ gap: 8 }}>
            <input type="checkbox" checked={out} onChange={(e) => setOut(e.target.checked)} />
            <span>{tr('خارج الخدمة مؤقتًا')}</span>
          </label>
          {out ? (
            <Field
              label={tr('سبب الخروج من الخدمة')}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          ) : null}
        </>
      ) : null}
    </Dialog>
  );
}
