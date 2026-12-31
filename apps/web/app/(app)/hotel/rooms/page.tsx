'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  HOTEL,
  type Board,
  type Options,
  type RoomType,
  type Season,
} from '../../../../components/hotel/data';
import { SeasonsPanel, WeekendDays } from '../../../../components/hotel/pricing';
import { isMoney, useSave } from '../../../../components/hotel/dialogs';
import { latin } from '../../../../components/inventory/common';
import { DialogButtons, Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Dialog, Field, SelectField } from '../../../../components/ui';
import { api, ApiError } from '../../../../lib/api';
import { formatAmount } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { HOTEL_ERRORS } from '../../../../lib/messages/hotel';
import { useSession } from '../../../../lib/session';

interface Settings {
  feePercent: string;
  feeName: string | null;
  weekendDays: number[];
}

export default function HotelRoomsPage() {
  const { access } = useSession();
  const writable = access.subscription.writable;
  const [open, setOpen] = useState<'type' | 'room' | RoomType | null>(null);
  const [editing, setEditing] = useState<Board['rooms'][number] | null>(null);
  const data = useLoad(
    async () => {
      const [types, board, options, settings, seasons] = await Promise.all([
        api<RoomType[]>(`${HOTEL}/room-types`),
        api<Board>(`${HOTEL}/board`),
        api<Options>(`${HOTEL}/options`),
        api<Settings>(`${HOTEL}/settings`),
        api<Season[]>(`${HOTEL}/seasons`),
      ]);
      return { types, board, options, settings, seasons };
    },
    '',
    HOTEL_ERRORS,
  );
  const saved = () => {
    setOpen(null);
    data.reload();
  };

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الغرف والأسعار')}</h1>
        <div className="t-row t-push">
          <Link href="/hotel" className="t-btn t-btn-ghost">
            {tr('الغرف اليوم')}
          </Link>
          {writable ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setOpen('type')}
              >
                {tr('نوع غرف جديد')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={!data.data?.types.length}
                onClick={() => setOpen('room')}
              >
                {tr('غرف جديدة')}
              </button>
            </>
          ) : null}
        </div>
      </div>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          <section className="t-panel">
            <div className="t-panel-h">
              <h2>{tr('أنواع الغرف')}</h2>
            </div>
            <div className="t-panel-b">
              <ul>
                {data.data.types.map((t) => (
                  <li key={t.id}>
                    {t.name} · {formatAmount(t.nightlyPrice)} {tr('لليلة')}
                    {t.weekendPrice
                      ? ` · ${tr('نهاية الأسبوع {amount}', { amount: formatAmount(t.weekendPrice) })}`
                      : ''}
                    {t.isActive ? '' : ` · ${tr('موقوف')}`}{' '}
                    {writable ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() => setOpen(t)}
                      >
                        {tr('تعديل')}
                        {t.monthlyPrice
                          ? ` · ${tr('شهريًا {amount}', { amount: formatAmount(t.monthlyPrice) })}`
                          : ''}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          </section>
          <section className="t-panel">
            <div className="t-panel-h">
              <h2>{tr('الغرف')}</h2>
            </div>
            <div className="t-panel-b">
              {data.data.board.rooms.length ? (
                <ul>
                  {data.data.board.rooms.map((x) => (
                    <li key={x.id}>
                      {x.number} · {x.type}{' '}
                      {writable ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => setEditing(x)}
                        >
                          {tr('تعديل')}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{tr('لا توجد غرف')}</p>
              )}
            </div>
          </section>
          <SeasonsPanel
            types={data.data.types}
            seasons={data.data.seasons}
            writable={writable}
            onSaved={data.reload}
          />
          <WeekendDays settings={data.data.settings} writable={writable} onSaved={data.reload} />
          <FeeForm settings={data.data.settings} writable={writable} onSaved={data.reload} />
          {editing ? (
            <EditRoomDialog
              room={editing}
              types={data.data.types}
              onClose={() => setEditing(null)}
              onSaved={() => {
                setEditing(null);
                data.reload();
              }}
            />
          ) : null}
          {open === 'room' ? (
            <RoomDialog
              types={data.data.types}
              options={data.data.options}
              onClose={() => setOpen(null)}
              onSaved={saved}
            />
          ) : null}
          {open && open !== 'room' ? (
            <TypeDialog
              type={open === 'type' ? undefined : open}
              onClose={() => setOpen(null)}
              onSaved={saved}
            />
          ) : null}
        </>
      )}
    </>
  );
}

function TypeDialog({
  type,
  onClose,
  onSaved,
}: {
  type?: RoomType;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(type?.name ?? '');
  const [price, setPrice] = useState(type?.nightlyPrice ?? '');
  const [weekend, setWeekend] = useState(type?.weekendPrice ?? '');
  const [monthly, setMonthly] = useState(type?.monthlyPrice ?? '');
  const { busy, error, save } = useSave(onSaved);
  const p = latin(price);
  const w = latin(weekend);
  const m = latin(monthly);
  return (
    <Dialog
      title={type ? tr('تعديل نوع الغرف') : tr('نوع غرف جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={
            busy ||
            !name.trim() ||
            !isMoney(p) ||
            !(Number(p) > 0) ||
            (w !== '' && (!isMoney(w) || !(Number(w) > 0))) ||
            (m !== '' && (!isMoney(m) || !(Number(m) > 0)))
          }
          onSave={() =>
            void save(() =>
              api(type ? `${HOTEL}/room-types/${type.id}` : `${HOTEL}/room-types`, {
                method: type ? 'PATCH' : 'POST',
                body: {
                  name: name.trim(),
                  nightlyPrice: p,
                  weekendPrice: w || null,
                  monthlyPrice: m || null,
                },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('اسم النوع (مثلًا: غرفة مزدوجة، شقة غرفتين)')}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={tr('سعر الليلة شامل الضريبة')}
        inputMode="decimal"
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <Field
        label={tr('سعر ليلة نهاية الأسبوع (اختياري)')}
        inputMode="decimal"
        value={weekend}
        onChange={(e) => setWeekend(e.target.value)}
      />
      <Field
        label={tr('الإيجار الشهري شامل الضريبة (اختياري)')}
        inputMode="decimal"
        value={monthly}
        onChange={(e) => setMonthly(e.target.value)}
      />
    </Dialog>
  );
}

/** One room, or several at once: 101-110. */
function RoomDialog({
  types,
  options,
  onClose,
  onSaved,
}: {
  types: RoomType[];
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [typeId, setType] = useState(types.find((t) => t.isActive)?.id ?? '');
  const [branchId, setBranch] = useState(options.branches[0]?.id ?? '');
  const [numbers, setNumbers] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const list = roomNumbers(latin(numbers));
  return (
    <Dialog
      title={tr('غرف جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !list.length || !typeId || !branchId}
          onSave={() =>
            void save(async () => {
              for (const number of list) {
                try {
                  await api(`${HOTEL}/rooms`, {
                    method: 'POST',
                    body: { branchId, typeId, number },
                  });
                } catch (err) {
                  // Already there, from before or from a first try that stopped half way.
                  if (!(err instanceof ApiError) || err.code !== 'ROOM_EXISTS') throw err;
                }
              }
            })
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('أرقام الغرف')}
        hint={tr('رقم واحد أو مدى، مثلًا 101-110 أو 201,202')}
        value={numbers}
        onChange={(e) => setNumbers(e.target.value)}
      />
      <SelectField label={tr('النوع')} value={typeId} onChange={(e) => setType(e.target.value)}>
        {types
          .filter((t) => t.isActive)
          .map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
      </SelectField>
      {options.branches.length > 1 ? (
        <SelectField
          label={tr('الفرع')}
          value={branchId}
          onChange={(e) => setBranch(e.target.value)}
        >
          {options.branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.nameAr}
            </option>
          ))}
        </SelectField>
      ) : null}
    </Dialog>
  );
}

function EditRoomDialog({
  room,
  types,
  onClose,
  onSaved,
}: {
  room: Board['rooms'][number];
  types: RoomType[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [number, setNumber] = useState(room.number);
  const [typeId, setType] = useState(room.typeId);
  const { busy, error, save } = useSave(onSaved);
  const send = (body: object) =>
    void save(() => api(`${HOTEL}/rooms/${room.id}`, { method: 'PATCH', body }));
  return (
    <Dialog
      title={tr('تعديل الغرفة')}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="t-btn t-btn-ghost"
            disabled={busy}
            onClick={() => send({ isActive: false })}
          >
            {tr('إيقاف الغرفة')}
          </button>
          <DialogButtons
            onClose={onClose}
            disabled={busy || !number.trim()}
            onSave={() => send({ number: latin(number.trim()), typeId })}
          />
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field label={tr('رقم الغرفة')} value={number} onChange={(e) => setNumber(e.target.value)} />
      <SelectField label={tr('النوع')} value={typeId} onChange={(e) => setType(e.target.value)}>
        {types
          .filter((t) => t.isActive || t.id === room.typeId)
          .map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
      </SelectField>
    </Dialog>
  );
}

/** "101-105, 201" as room numbers; at most 100 at once. */
export function roomNumbers(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[,،]/)) {
    const t = part.trim();
    if (!t) continue;
    const range = /^(\d{1,6})\s*-\s*(\d{1,6})$/.exec(t);
    if (range) {
      const [from, to] = [Number(range[1]), Number(range[2])];
      if (to < from || to - from >= 100) return [];
      for (let n = from; n <= to; n++) out.push(String(n));
    } else {
      if (t.length > 20) return [];
      out.push(t);
    }
  }
  return out.length > 100 ? [] : [...new Set(out)];
}

/** A lodging or service fee added on the room price, such as the Saudi municipality fee. */
function FeeForm({
  settings,
  writable,
  onSaved,
}: {
  settings: Settings;
  writable: boolean;
  onSaved: () => void;
}) {
  const [percent, setPercent] = useState(settings.feePercent);
  const [name, setName] = useState(settings.feeName ?? '');
  const { busy, error, save } = useSave(onSaved);
  const p = latin(percent);
  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2>{tr('رسم على الإقامة')}</h2>
      </div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        <p className="t-muted">
          {tr('إذا كان لديك رسم إشغال للبلدية أو رسم خدمة، فاكتب نسبته. راجع النسبة مع محاسبك.')}
        </p>
        <Field
          label={tr('النسبة %')}
          inputMode="decimal"
          value={percent}
          onChange={(e) => setPercent(e.target.value)}
        />
        <Field
          label={tr('الاسم في الفاتورة (اختياري)')}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {writable ? (
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy || !/^\d{1,3}(\.\d{1,2})?$/.test(p) || Number(p) > 100}
            onClick={() =>
              void save(() =>
                api(`${HOTEL}/settings`, {
                  method: 'PUT',
                  body: { feePercent: p, feeName: name.trim() || null },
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
