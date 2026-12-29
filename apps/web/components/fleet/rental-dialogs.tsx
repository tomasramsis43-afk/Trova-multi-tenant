'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { FLEET_ERRORS } from '../../lib/messages/fleet';
import { latin } from '../inventory/common';
import { DialogButtons, grid, money, useLoad } from '../purchases/common';
import { CUSTOMERS, type Customer } from '../sales/data';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { FLEET, type FreeCar, type Options, type Quote, type Rental } from './data';
import { isMoney, useSave } from './dialogs';

const matches = (c: Customer, q: string) =>
  `${c.nameAr} ${c.nameEn} ${c.code} ${c.phone ?? ''}`
    .toLowerCase()
    .includes(q.trim().toLowerCase());

const isKm = (v: string) => /^\d{1,8}$/.test(v);
const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export function BookDialog({
  options,
  customers,
  onClose,
  onSaved,
}: {
  options: Options;
  customers: Customer[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [startDate, setStart] = useState(today());
  const [endDate, setEnd] = useState(nextDay(today()));
  const [vehicleId, setVehicle] = useState('');
  const [list, setList] = useState(customers);
  const [customerId, setCustomer] = useState('');
  const [search, setSearch] = useState('');
  // The list holds the first page only; an older customer is found by name or mobile.
  const find = (q: string) => {
    setSearch(q);
    if (q.trim().length < 2) return;
    void api<Customer[]>(`${CUSTOMERS}?q=${encodeURIComponent(q.trim())}&limit=50`).then(
      (found) =>
        setList((old) => [...old, ...found.filter((c) => !old.some((o) => o.id === c.id))]),
      () => undefined,
    );
  };
  const [rate, setRate] = useState('');
  const [taxCodeId, setTax] = useState(
    options.saleTaxId ??
      (options.taxCodes.find((t) => Number(t.rate) > 0) ?? options.taxCodes[0])?.id ??
      '',
  );
  const [kmPerDay, setKm] = useState('');
  const [extra, setExtra] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const period = endDate > startDate;
  const cars = useLoad(
    () =>
      period
        ? api<FreeCar[]>(`${FLEET}/rentals/availability?startDate=${startDate}&endDate=${endDate}`)
        : Promise.resolve([] as FreeCar[]),
    `${startDate}:${endDate}`,
    FLEET_ERRORS,
  );
  const chosen = cars.data?.find((c) => c.id === vehicleId);
  const price = latin(rate !== '' ? rate : (chosen?.dailyRate ?? ''));
  const km = latin(kmPerDay);
  const over = latin(extra);
  const valid =
    period &&
    chosen &&
    customerId &&
    taxCodeId &&
    isMoney(price) &&
    Number(price) > 0 &&
    (!km || (isKm(km) && Number(km) > 0)) &&
    (!over || isMoney(over));

  return (
    <Dialog
      title={tr('حجز جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/rentals`, {
                method: 'POST',
                body: {
                  vehicleId,
                  customerId,
                  startDate,
                  endDate,
                  dailyRate: price,
                  taxCodeId,
                  kmPerDay: km ? Number(km) : null,
                  ...(over ? { extraKmPrice: over } : {}),
                },
              }),
            )
          }
          disabled={busy || !valid}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('من تاريخ')}
          type="date"
          value={startDate}
          onChange={(e) => setStart(e.target.value)}
        />
        <Field
          label={tr('إلى تاريخ')}
          type="date"
          value={endDate}
          onChange={(e) => setEnd(e.target.value)}
        />
      </div>
      <SelectField
        label={tr('السيارة المتاحة')}
        value={vehicleId}
        onChange={(e) => setVehicle(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        {cars.data?.map((c) => (
          <option key={c.id} value={c.id}>
            {c.plate} {c.name}
          </option>
        ))}
      </SelectField>
      <Field label={tr('بحث عن عميل')} value={search} onChange={(e) => find(e.target.value)} />
      <SelectField
        label={tr('العميل')}
        value={customerId}
        onChange={(e) => setCustomer(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        {list
          .filter((c) => c.id === customerId || (c.isActive && matches(c, search)))
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.nameAr}
            </option>
          ))}
      </SelectField>
      <div style={grid}>
        <Field
          label={tr('سعر اليوم شامل الضريبة')}
          inputMode="decimal"
          value={rate !== '' ? rate : (chosen?.dailyRate ?? '')}
          onChange={(e) => setRate(e.target.value)}
        />
        <SelectField
          label={tr('الضريبة')}
          value={taxCodeId}
          onChange={(e) => setTax(e.target.value)}
        >
          {options.taxCodes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.nameAr}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('كيلومترات مسموحة في اليوم (اختياري)')}
          inputMode="numeric"
          value={kmPerDay}
          onChange={(e) => setKm(e.target.value)}
        />
        <Field
          label={tr('سعر الكيلومتر الزيادة')}
          inputMode="decimal"
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

export function HandOverDialog({
  rental,
  onClose,
  onSaved,
}: {
  rental: Rental;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(rental.customer);
  const [idNumber, setId] = useState('');
  const [license, setLicense] = useState('');
  const [expiry, setExpiry] = useState('');
  const [km, setKm] = useState(String(rental.odometer));
  const { busy, error, save } = useSave(onSaved);
  const reading = latin(km);
  const valid = name.trim() && idNumber.trim() && license.trim() && expiry && isKm(reading);
  return (
    <Dialog
      title={tr('تسليم السيارة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تأكيد')}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/rentals/${rental.id}/hand-over`, {
                method: 'POST',
                body: {
                  renterName: name.trim(),
                  renterIdNumber: latin(idNumber.trim()),
                  licenseNumber: latin(license.trim()),
                  licenseExpiry: expiry,
                  kmOut: Number(reading),
                },
              }),
            )
          }
          disabled={busy || !valid}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('اسم السائق المستأجر')}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <div style={grid}>
        <Field label={tr('رقم الهوية')} value={idNumber} onChange={(e) => setId(e.target.value)} />
        <Field
          label={tr('رقم الرخصة')}
          value={license}
          onChange={(e) => setLicense(e.target.value)}
        />
        <Field
          label={tr('انتهاء الرخصة')}
          type="date"
          value={expiry}
          onChange={(e) => setExpiry(e.target.value)}
        />
        <Field
          label={tr('قراءة العداد')}
          inputMode="numeric"
          value={km}
          onChange={(e) => setKm(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

export function ChargeDialog({
  rental,
  onClose,
  onSaved,
}: {
  rental: Rental;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const value = latin(amount);
  return (
    <Dialog
      title={tr('إضافة على الحساب')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/rentals/${rental.id}/charges`, {
                method: 'POST',
                body: { description: description.trim(), amount: value },
              }),
            )
          }
          disabled={busy || !description.trim() || !isMoney(value) || Number(value) <= 0}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('البيان (تلفيات، مخالفة، وقود)')}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <Field
        label={tr('المبلغ شامل الضريبة')}
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
    </Dialog>
  );
}

export function ExtendDialog({
  rental,
  onClose,
  onSaved,
}: {
  rental: Rental;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [endDate, setEnd] = useState(rental.endDate);
  const out = rental.status === 'active';
  const [kmOut, setKmOut] = useState(String(rental.kmOut ?? ''));
  const reading = latin(kmOut);
  const { busy, error, save } = useSave(onSaved);
  return (
    <Dialog
      title={tr('تغيير تاريخ الرجوع')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/rentals/${rental.id}`, {
                method: 'PATCH',
                body: {
                  endDate,
                  ...(out && Number(reading) !== rental.kmOut ? { kmOut: Number(reading) } : {}),
                },
              }),
            )
          }
          disabled={busy || endDate <= rental.startDate || (out && !isKm(reading))}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('تاريخ الرجوع')}
        type="date"
        value={endDate}
        onChange={(e) => setEnd(e.target.value)}
      />
      {out ? (
        <Field
          label={tr('العداد عند التسليم')}
          inputMode="numeric"
          value={kmOut}
          onChange={(e) => setKmOut(e.target.value)}
        />
      ) : null}
    </Dialog>
  );
}

/** A deposit, money given back, or what is still owed. */
export function MoneyDialog({
  title,
  options,
  branchId,
  initial,
  path,
  onClose,
  onSaved,
}: {
  title: string;
  options: Options;
  branchId: string;
  initial: string;
  path: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const cash = options.branches.find((b) => b.id === branchId)?.accounts ?? [];
  const [accountId, setAccount] = useState(cash[0]?.id ?? '');
  const [amount, setAmount] = useState(initial);
  // The same key on a retry, so a lost answer never takes the money twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const { busy, error, save } = useSave(onSaved);
  const value = latin(amount);
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/${path}`, {
                method: 'POST',
                body: { requestId, accountId, amount: value },
              }),
            )
          }
          disabled={busy || !accountId || !isMoney(value) || Number(value) <= 0}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('المبلغ')}
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      <SelectField
        label={tr('الحساب')}
        value={accountId}
        onChange={(e) => setAccount(e.target.value)}
      >
        {cash.map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} {a.nameAr}
          </option>
        ))}
      </SelectField>
    </Dialog>
  );
}

export function ReturnDialog({
  rental,
  options,
  onClose,
  onSaved,
}: {
  rental: Rental;
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const cash = options.branches.find((b) => b.id === rental.branchId)?.accounts ?? [];
  const [returnDate, setDate] = useState(rental.today);
  const [km, setKm] = useState('');
  const [accountId, setAccount] = useState(cash[0]?.id ?? '');
  const [paid, setPaid] = useState<string | null>(null);
  const reading = latin(km);
  const ready = isKm(reading) && Number(reading) >= (rental.kmOut ?? 0) && returnDate !== '';
  const quote = useLoad(
    () =>
      ready
        ? api<Quote>(`${FLEET}/rentals/${rental.id}/quote?returnDate=${returnDate}&kmIn=${reading}`)
        : Promise.resolve(null),
    `${returnDate}:${ready ? reading : ''}`,
    FLEET_ERRORS,
  );
  const { busy, error, save } = useSave(onSaved);
  const bill = quote.data;
  const deposit = bill ? Math.min(Number(bill.deposits), Number(bill.total)) : 0;
  const rest = bill ? (Number(bill.total) - deposit).toFixed(2) : '0.00';
  const amount = paid === null ? rest : latin(paid);
  const valid =
    bill &&
    isMoney(amount) &&
    Number(amount) <= Number(rest) &&
    (Number(amount) === 0 || accountId !== '');

  return (
    <Dialog
      title={tr('استلام السيارة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('استلم وأصدر الفاتورة')}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/rentals/${rental.id}/return`, {
                method: 'POST',
                body: {
                  returnDate,
                  kmIn: Number(reading),
                  total: bill!.total,
                  amount,
                  ...(Number(amount) > 0 ? { accountId } : {}),
                  onAccount: Number(amount) < Number(rest),
                },
              }),
            )
          }
          disabled={busy || !valid}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {quote.error ? <Alert tone="bad" title={quote.error} /> : null}
      <div style={grid}>
        <Field
          label={tr('تاريخ الرجوع')}
          type="date"
          value={returnDate}
          max={rental.today}
          onChange={(e) => setDate(e.target.value)}
        />
        <Field
          label={tr('قراءة العداد')}
          inputMode="numeric"
          value={km}
          onChange={(e) => setKm(e.target.value)}
          hint={tr('عند التسليم: {km}', { km: rental.kmOut ?? 0 })}
        />
      </div>
      {bill ? (
        <>
          <ul>
            <li>
              {tr('الإيجار {days} يوم', { days: bill.days })}: {money(bill.rent, options.currency)}
            </li>
            {bill.extraKm ? (
              <li>
                {tr('كيلومترات زيادة {km}', { km: bill.extraKm })}:{' '}
                {money(bill.extraKmAmount, options.currency)}
              </li>
            ) : null}
            {Number(bill.charges) ? (
              <li>
                {tr('إضافات')}: {money(bill.charges, options.currency)}
              </li>
            ) : null}
          </ul>
          <p>
            <b>
              {tr('الإجمالي')}: {money(bill.total, options.currency)}
            </b>
          </p>
          {deposit ? (
            <p>{tr('من التأمين المحفوظ: {amount}', { amount: formatAmount(String(deposit)) })}</p>
          ) : null}
          <div style={grid}>
            <Field
              label={tr('المدفوع الآن')}
              inputMode="decimal"
              value={paid ?? rest}
              onChange={(e) => setPaid(e.target.value)}
              hint={tr('اللي ما يتدفعش يفضل على حساب العميل')}
            />
            <SelectField
              label={tr('الحساب')}
              value={accountId}
              onChange={(e) => setAccount(e.target.value)}
            >
              {cash.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.nameAr}
                </option>
              ))}
            </SelectField>
          </div>
        </>
      ) : (
        <p className="t-muted">
          {tr('تاريخ الحجز {from} إلى {to}', {
            from: formatDate(rental.startDate),
            to: formatDate(rental.endDate),
          })}
        </p>
      )}
    </Dialog>
  );
}
