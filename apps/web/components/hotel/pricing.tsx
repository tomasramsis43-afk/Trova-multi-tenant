'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { DialogButtons } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { HOTEL, type RoomType, type Season } from './data';
import { isMoney, useSave } from './dialogs';

const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export function SeasonsPanel({
  types,
  seasons,
  writable,
  onSaved,
}: {
  types: RoomType[];
  seasons: Season[];
  writable: boolean;
  onSaved: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const { busy, error, save } = useSave(onSaved);
  const names = new Map(types.map((t) => [t.id, t.name]));
  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2>{tr('أسعار المواسم')}</h2>
        {writable && types.length ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-btn-sm t-push"
            onClick={() => setAdding(true)}
          >
            {tr('موسم جديد')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        <p className="t-muted">
          {tr('سعر الموسم يسبق سعر النوع، والحجوزات التي تمت تبقى بأسعارها المتفق عليها.')}
        </p>
        {seasons.length ? (
          <ul>
            {seasons.map((s) => (
              <li key={s.id}>
                {s.name} · {names.get(s.typeId)} · {formatDate(s.from)} ← {formatDate(s.to)} ·{' '}
                {formatAmount(s.price)}
                {s.weekendPrice
                  ? ` · ${tr('نهاية الأسبوع {amount}', { amount: formatAmount(s.weekendPrice) })}`
                  : ''}{' '}
                {writable ? (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void save(() => api(`${HOTEL}/seasons/${s.id}`, { method: 'DELETE' }))
                    }
                  >
                    {tr('حذف')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p>{tr('لا توجد مواسم')}</p>
        )}
      </div>
      {adding ? (
        <SeasonDialog
          types={types.filter((t) => t.isActive)}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            onSaved();
          }}
        />
      ) : null}
    </section>
  );
}

function SeasonDialog({
  types,
  onClose,
  onSaved,
}: {
  types: RoomType[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [typeId, setType] = useState(types[0]?.id ?? '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [price, setPrice] = useState('');
  const [weekend, setWeekend] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const p = latin(price);
  const w = latin(weekend);
  const valid =
    name.trim() !== '' &&
    typeId !== '' &&
    from !== '' &&
    to >= from &&
    isMoney(p) &&
    Number(p) > 0 &&
    (w === '' || (isMoney(w) && Number(w) > 0));
  return (
    <Dialog
      title={tr('موسم جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/seasons`, {
                method: 'POST',
                body: {
                  typeId,
                  name: name.trim(),
                  from,
                  to,
                  price: p,
                  weekendPrice: w || null,
                },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('اسم الموسم (مثلًا: العيد، الصيف)')}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <SelectField label={tr('النوع')} value={typeId} onChange={(e) => setType(e.target.value)}>
        {types.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </SelectField>
      <Field label={tr('من')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      <Field
        label={tr('إلى (آخر ليلة)')}
        type="date"
        min={from || undefined}
        value={to}
        onChange={(e) => setTo(e.target.value)}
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
    </Dialog>
  );
}

/** Which nights the weekend price applies to. */
export function WeekendDays({
  settings,
  writable,
  onSaved,
}: {
  settings: { feePercent: string; feeName: string | null; weekendDays: number[] };
  writable: boolean;
  onSaved: () => void;
}) {
  const [days, setDays] = useState(settings.weekendDays);
  const { busy, error, save } = useSave(onSaved);
  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2>{tr('ليالي نهاية الأسبوع')}</h2>
      </div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        <div className="t-row">
          {WEEKDAYS.map((name, i) => (
            <label key={name} className="t-row">
              <input
                type="checkbox"
                disabled={!writable}
                checked={days.includes(i)}
                onChange={(e) =>
                  setDays(e.target.checked ? [...days, i] : days.filter((d) => d !== i))
                }
              />
              {tr(name)}
            </label>
          ))}
        </div>
        {writable ? (
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy || days.length > 6}
            onClick={() =>
              void save(() =>
                api(`${HOTEL}/settings`, {
                  method: 'PUT',
                  body: {
                    feePercent: settings.feePercent,
                    feeName: settings.feeName,
                    weekendDays: days,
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
