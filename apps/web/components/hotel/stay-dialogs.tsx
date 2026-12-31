'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { HOTEL_ERRORS } from '../../lib/messages/hotel';
import { DialogButtons, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  HOTEL,
  ID_TYPES,
  type FreeRoom,
  type Goods,
  type Guest,
  type Options,
  type Stay,
} from './data';
import { isMoney, useSave } from './dialogs';

interface Props {
  stay: Stay;
  onClose: () => void;
  onSaved: () => void;
}

const blank = (name: string): Guest => ({
  name,
  idType: 'national',
  idNumber: '',
  nationality: '',
});

/** Every guest with their papers, as the law asks before they take the room. */
export function CheckInDialog({ stay, onClose, onSaved }: Props) {
  const [guests, setGuests] = useState<Guest[]>(
    stay.guests.length ? stay.guests : [blank(stay.guest)],
  );
  const { busy, error, save } = useSave(onSaved);
  const set = (i: number, patch: Partial<Guest>) =>
    setGuests(guests.map((g, n) => (n === i ? { ...g, ...patch } : g)));
  const valid = guests.every((g) => g.name.trim() && g.idNumber.trim() && g.nationality.trim());

  return (
    <Dialog
      title={tr('تسجيل وصول الغرفة {room}', { room: stay.room })}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تسجيل الوصول')}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/reservations/${stay.id}/check-in`, {
                method: 'POST',
                body: {
                  guests: guests.map((g) => ({
                    name: g.name.trim(),
                    idType: g.idType,
                    idNumber: latin(g.idNumber.trim()),
                    nationality: g.nationality.trim(),
                  })),
                },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {guests.map((g, i) => (
        <fieldset key={i}>
          <legend>{i === 0 ? tr('النزيل الرئيسي') : tr('مرافق')}</legend>
          <Field
            label={tr('الاسم')}
            value={g.name}
            onChange={(e) => set(i, { name: e.target.value })}
          />
          <SelectField
            label={tr('نوع الهوية')}
            value={g.idType}
            onChange={(e) => set(i, { idType: e.target.value as Guest['idType'] })}
          >
            {Object.entries(ID_TYPES).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('رقم الهوية')}
            value={g.idNumber}
            onChange={(e) => set(i, { idNumber: e.target.value })}
          />
          <Field
            label={tr('الجنسية')}
            value={g.nationality}
            onChange={(e) => set(i, { nationality: e.target.value })}
          />
        </fieldset>
      ))}
      <button
        type="button"
        className="t-btn t-btn-ghost t-btn-sm"
        onClick={() => setGuests([...guests, blank('')])}
      >
        {tr('إضافة مرافق')}
      </button>
    </Dialog>
  );
}

export function ChargeDialog({ stay, onClose, onSaved }: Props) {
  const [description, setDescription] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  // Goods from the store (a minibar) leave it when the stay is invoiced.
  const [itemId, setItem] = useState('');
  const goods = useLoad(
    () => api<Goods[]>(`${HOTEL}/reservations/${stay.id}/items`),
    stay.id,
    HOTEL_ERRORS,
  );
  const pick = (id: string) => {
    setItem(id);
    const g = goods.data?.find((x) => x.id === id);
    if (g) {
      setDescription(g.nameAr);
      setPrice(g.price ?? '');
    }
  };
  const { busy, error, save } = useSave(onSaved);
  const q = latin(qty);
  const p = latin(price);
  const valid = description.trim() !== '' && isMoney(p) && Number(p) > 0 && Number(q) > 0;

  return (
    <Dialog
      title={tr('خدمة على حساب النزيل')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/reservations/${stay.id}/charges`, {
                method: 'POST',
                body: {
                  description: description.trim(),
                  qty: q,
                  unitPrice: p,
                  ...(itemId ? { itemId } : {}),
                },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {goods.data?.length ? (
        <SelectField
          label={tr('صنف من المخزون (مثلًا الميني بار، اختياري)')}
          value={itemId}
          onChange={(e) => pick(e.target.value)}
        >
          <option value="">{tr('خدمة بدون مخزون')}</option>
          {goods.data.map((g) => (
            <option key={g.id} value={g.id}>
              {g.nameAr} · {tr('المتاح {n}', { n: g.available })}
            </option>
          ))}
        </SelectField>
      ) : null}
      <Field
        label={tr('الخدمة')}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <Field
        label={tr('الكمية')}
        inputMode="decimal"
        value={qty}
        onChange={(e) => setQty(e.target.value)}
      />
      <Field
        label={tr('سعر الوحدة شامل الضريبة')}
        inputMode="decimal"
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
    </Dialog>
  );
}

/** Dates and price of a booking; a guest who is in may stay longer. */
export function EditDialog({ stay, options, onClose, onSaved }: Props & { options: Options }) {
  const [arrival, setArrival] = useState(stay.arrival);
  const [departure, setDeparture] = useState(stay.departure);
  // A booking priced from the list keeps its nights unless a single rate is typed.
  const listed = Boolean(stay.nightRates);
  const monthly = stay.monthlyRate !== null;
  const [rate, setRate] = useState(monthly ? stay.monthlyRate! : listed ? '' : stay.nightlyRate);
  const [roomId, setRoom] = useState(stay.roomId);
  const [taxCodeId, setTax] = useState('');
  const free = useLoad(
    () =>
      departure > arrival
        ? api<FreeRoom[]>(
            `${HOTEL}/availability?arrival=${arrival}&departure=${departure}&except=${stay.id}`,
          )
        : Promise.resolve([] as FreeRoom[]),
    `${arrival}:${departure}`,
    HOTEL_ERRORS,
  );
  const rooms = (free.data ?? []).filter((x) => x.branchId === stay.branchId);
  const { busy, error, save } = useSave(onSaved);
  const inside = stay.status === 'checked_in';
  const r = latin(rate);

  return (
    <Dialog
      title={tr('تعديل الحجز')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={
            busy ||
            departure <= arrival ||
            (monthly && rate === '') ||
            (rate !== '' && (!isMoney(r) || !(Number(r) > 0)))
          }
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/reservations/${stay.id}`, {
                method: 'PATCH',
                body: {
                  departure,
                  ...(monthly
                    ? r === stay.monthlyRate
                      ? {}
                      : { monthlyRate: r }
                    : rate === '' || (!listed && r === stay.nightlyRate)
                      ? {}
                      : { nightlyRate: r }),
                  ...(inside ? {} : { arrival }),
                  ...(roomId === stay.roomId ? {} : { roomId }),
                  ...(taxCodeId ? { taxCodeId } : {}),
                },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {inside ? null : (
        <Field
          label={tr('تاريخ الوصول')}
          type="date"
          value={arrival}
          onChange={(e) => setArrival(e.target.value)}
        />
      )}
      <Field
        label={tr('تاريخ المغادرة')}
        type="date"
        value={departure}
        onChange={(e) => setDeparture(e.target.value)}
      />
      <SelectField label={tr('الغرفة')} value={roomId} onChange={(e) => setRoom(e.target.value)}>
        {rooms.some((x) => x.id === stay.roomId) ? null : (
          <option value={stay.roomId}>{stay.room}</option>
        )}
        {rooms.map((x) => (
          <option key={x.id} value={x.id}>
            {x.number} · {x.type}
          </option>
        ))}
      </SelectField>
      {stay.billedUntil ? (
        <p className="t-muted">{tr('بعد إصدار فاتورة إيجار لا يتغير السعر ولا الضريبة.')}</p>
      ) : (
        <>
          <SelectField
            label={tr('الضريبة')}
            value={taxCodeId}
            onChange={(e) => setTax(e.target.value)}
          >
            <option value="">{tr('بدون تغيير')}</option>
            {options.taxCodes.map((x) => (
              <option key={x.id} value={x.id}>
                {x.nameAr}
              </option>
            ))}
          </SelectField>
          <Field
            label={monthly ? tr('الإيجار الشهري شامل الضريبة') : tr('سعر الليلة شامل الضريبة')}
            hint={
              listed && !monthly
                ? tr('اتركه فارغًا للإبقاء على أسعار الليالي المتفق عليها.')
                : undefined
            }
            inputMode="decimal"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
          />
        </>
      )}
    </Dialog>
  );
}

export function CheckoutDialog({
  stay,
  options,
  onClose,
  onSaved,
  onStale,
}: Props & { options: Options; onStale: () => void }) {
  const early = stay.leaveNow ?? null;
  const [leaveNow, setLeaveNow] = useState(early !== null);
  const bill = (leaveNow && early) || stay.bill!;
  const accounts = options.branches.find((b) => b.id === stay.branchId)?.accounts ?? [];
  const [accountId, setAccount] = useState(accounts[0]?.id ?? '');
  const [onAccount, setOnAccount] = useState(false);
  const rentOwed = (stay.rent ?? []).reduce((sum, r) => sum + Number(r.owed), 0);
  const rest = Math.max(0, Number(bill.total) - Number(stay.deposits)).toFixed(2);
  const [amount, setAmount] = useState<string | null>(null);
  const value = latin(amount ?? '0');
  const { busy, error, save } = useSave(onSaved, onStale);
  const paying = onAccount ? value : rest;
  const valid =
    isMoney(paying) && Number(paying) <= Number(rest) && (Number(paying) === 0 || accountId !== '');

  return (
    <Dialog
      title={tr('تسجيل المغادرة وإصدار الفاتورة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تأكيد الخروج')}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/reservations/${stay.id}/check-out`, {
                method: 'POST',
                body: {
                  departure: bill.departure,
                  total: bill.total,
                  amount: paying,
                  ...(Number(paying) > 0 ? { accountId } : {}),
                  ...(onAccount ? { onAccount: true } : {}),
                },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {rentOwed > 0 ? (
        <Alert
          tone="bad"
          title={tr('فواتير إيجار غير محصلة: {amount}', {
            amount: formatAmount(rentOwed.toFixed(2)),
          })}
        />
      ) : null}
      {early ? (
        <label className="t-row">
          <input
            type="checkbox"
            checked={leaveNow}
            onChange={(e) => setLeaveNow(e.target.checked)}
          />
          {tr('مغادرة مبكرة: احتساب حتى اليوم فقط')}
        </label>
      ) : null}
      <p>
        {tr('{nights} ليلة', { nights: bill.nights })} · {tr('الإجمالي')} {formatAmount(bill.total)}
      </p>
      <p>
        {tr('مدفوع مقدمًا')} {formatAmount(stay.deposits)} · {tr('المطلوب الآن')}{' '}
        {formatAmount(rest)}
      </p>
      {Number(rest) > 0 ? (
        <>
          <label className="t-row">
            <input
              type="checkbox"
              checked={onAccount}
              onChange={(e) => setOnAccount(e.target.checked)}
            />
            {tr('ترك المتبقي على حساب العميل')}
          </label>
          {onAccount ? (
            <Field
              label={tr('المدفوع الآن')}
              inputMode="decimal"
              value={amount ?? '0'}
              onChange={(e) => setAmount(e.target.value)}
            />
          ) : null}
          <SelectField
            label={tr('الحساب')}
            value={accountId}
            onChange={(e) => setAccount(e.target.value)}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.nameAr}
              </option>
            ))}
          </SelectField>
        </>
      ) : null}
    </Dialog>
  );
}

/** Cancel or no-show. With a deposit, says how much is kept as a fee and returns the rest. */
export function CloseDialog({
  stay,
  options,
  status,
  collect,
  onClose,
  onSaved,
}: Props & { options: Options; status: 'cancel' | 'no-show'; collect: boolean }) {
  const held = Number(stay.deposits) > 0;
  const accounts = options.branches.find((b) => b.id === stay.branchId)?.accounts ?? [];
  const [fee, setFee] = useState('0');
  const [accountId, setAccount] = useState(accounts[0]?.id ?? '');
  const { busy, error, save } = useSave(onSaved);
  const value = latin(fee) || '0';
  const within = isMoney(value) && Number(value) <= Number(stay.deposits);
  const back = within ? Number(stay.deposits) - Number(value) : 0;
  const valid = !held || (collect && within && (back <= 0 || accountId !== ''));

  return (
    <Dialog
      title={status === 'cancel' ? tr('إلغاء الحجز') : tr('لم يحضر')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/reservations/${stay.id}/${status}`, {
                method: 'POST',
                body: held ? { fee: value, accountId: back > 0 ? accountId : undefined } : {},
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>{tr('ستُتاح الغرفة للحجز مرة أخرى.')}</p>
      {stay.groupId && held ? (
        <p>{tr('دفعة المجموعة تبقى لباقي الغرف ما لم تُخصم منها رسوم إلغاء.')}</p>
      ) : null}
      {held && !collect ? (
        <Alert tone="bad" title={tr('توجد دفعة مقدمة. من يقوم بالتحصيل هو من يغلق الحجز.')} />
      ) : null}
      {held && collect ? (
        <>
          <p>{tr('مدفوع مقدمًا {amount}', { amount: formatAmount(stay.deposits) })}</p>
          <Field
            label={tr('رسم إلغاء يتخصم من الدفعة')}
            inputMode="decimal"
            value={fee}
            onChange={(e) => setFee(e.target.value)}
            hint={
              within
                ? tr('سيُرد إلى النزيل {amount}', { amount: formatAmount(back.toFixed(2)) })
                : tr('الرسم أكبر من المدفوع.')
            }
          />
          {back > 0 ? (
            <SelectField
              label={tr('الحساب')}
              value={accountId}
              onChange={(e) => setAccount(e.target.value)}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.nameAr}
                </option>
              ))}
            </SelectField>
          ) : null}
        </>
      ) : null}
    </Dialog>
  );
}
