'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { FLEET_ERRORS } from '../../lib/messages/fleet';
import { latin } from '../inventory/common';
import { DialogButtons, grid, money, useLoad } from '../purchases/common';
import type { Customer } from '../sales/data';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CustomerPick } from './customer-pick';
import { FLEET, FUEL, type FreeCar, type Options, type Quote, type Rental } from './data';
import { isMoney, useSave } from './dialogs';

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
  const [customerId, setCustomer] = useState('');
  const [rate, setRate] = useState('');
  const [taxCodeId, setTax] = useState(
    options.saleTaxId ??
      (options.taxCodes.find((t) => Number(t.rate) > 0) ?? options.taxCodes[0])?.id ??
      '',
  );
  const [kmPerDay, setKm] = useState('');
  const [extra, setExtra] = useState('');
  const [returnBranchId, setReturnBranch] = useState('');
  const [dropoff, setDropoff] = useState('');
  // Null: still the car's own price.
  const [weekly, setWeekly] = useState<string | null>(null);
  const [monthly, setMonthly] = useState<string | null>(null);
  const [late, setLate] = useState<string | null>(null);
  const fee = latin(dropoff);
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
    (!over || isMoney(over)) &&
    (!fee || isMoney(fee)) &&
    [weekly, monthly, late].every((v) => !v || (isMoney(latin(v)) && Number(latin(v)) > 0));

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
                  ...(returnBranchId ? { returnBranchId } : {}),
                  ...(fee && returnBranchId ? { dropoffFee: fee } : {}),
                  ...(weekly === null ? {} : { weeklyRate: latin(weekly) || null }),
                  ...(monthly === null ? {} : { monthlyRate: latin(monthly) || null }),
                  ...(late === null ? {} : { lateHourRate: latin(late) || null }),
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
      <CustomerPick customers={customers} value={customerId} onChange={setCustomer} />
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
        {options.branches.length > 1 ? (
          <>
            <SelectField
              label={tr('فرع الرجوع')}
              value={returnBranchId}
              onChange={(e) => setReturnBranch(e.target.value)}
            >
              <option value="">{tr('نفس فرع السيارة')}</option>
              {options.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('رسوم التسليم في فرع آخر')}
              inputMode="decimal"
              value={dropoff}
              onChange={(e) => setDropoff(e.target.value)}
            />
          </>
        ) : null}
      </div>
      {chosen ? (
        <div style={grid}>
          <Field
            label={tr('سعر الأسبوع (اختياري)')}
            inputMode="decimal"
            value={weekly ?? chosen.weeklyRate ?? ''}
            onChange={(e) => setWeekly(e.target.value)}
          />
          <Field
            label={tr('سعر الشهر (30 يومًا، اختياري)')}
            inputMode="decimal"
            value={monthly ?? chosen.monthlyRate ?? ''}
            onChange={(e) => setMonthly(e.target.value)}
          />
          <Field
            label={tr('سعر ساعة التأخير (اختياري)')}
            inputMode="decimal"
            value={late ?? chosen.lateHourRate ?? ''}
            onChange={(e) => setLate(e.target.value)}
          />
        </div>
      ) : null}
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
  const [at, setAt] = useState(() => new Date().toTimeString().slice(0, 5));
  const [second, setSecond] = useState('');
  const [secondLicense, setSecondLicense] = useState('');
  const [secondExpiry, setSecondExpiry] = useState('');
  const [fuel, setFuel] = useState('');
  const [condition, setCondition] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const reading = latin(km);
  const extraAll = second.trim() && secondLicense.trim() && secondExpiry;
  const extraNone = !second.trim() && !secondLicense.trim() && !secondExpiry;
  const valid =
    name.trim() &&
    idNumber.trim() &&
    license.trim() &&
    expiry &&
    isKm(reading) &&
    at !== '' &&
    (extraAll || extraNone);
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
                  pickupTime: at,
                  ...(fuel ? { fuelOut: Number(fuel) } : {}),
                  ...(condition.trim() ? { conditionOut: condition.trim() } : {}),
                  ...(extraAll
                    ? {
                        extraDriver: {
                          name: second.trim(),
                          licenseNumber: latin(secondLicense.trim()),
                          licenseExpiry: secondExpiry,
                        },
                      }
                    : {}),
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
        <Field
          label={tr('وقت التسليم')}
          type="time"
          value={at}
          onChange={(e) => setAt(e.target.value)}
        />
      </div>
      <ConditionFields fuel={fuel} setFuel={setFuel} note={condition} setNote={setCondition} />
      <p className="t-muted">{tr('سائق إضافي (اختياري)')}</p>
      <div style={grid}>
        <Field label={tr('الاسم')} value={second} onChange={(e) => setSecond(e.target.value)} />
        <Field
          label={tr('رقم الرخصة')}
          value={secondLicense}
          onChange={(e) => setSecondLicense(e.target.value)}
        />
        <Field
          label={tr('انتهاء الرخصة')}
          type="date"
          value={secondExpiry}
          onChange={(e) => setSecondExpiry(e.target.value)}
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
  const [requestId] = useState(() => crypto.randomUUID());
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
                body: { description: description.trim(), amount: value, requestId },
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
  extra,
  onClose,
  onSaved,
}: {
  title: string;
  options: Options;
  branchId: string;
  initial: string;
  path: string;
  extra?: Record<string, string>;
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
                body: { requestId, accountId, amount: value, ...extra },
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
  const [at, setAt] = useState(() => new Date().toTimeString().slice(0, 5));
  const [branch, setBranch] = useState(rental.returnBranchId ?? rental.branchId);
  const [fuel, setFuel] = useState('');
  const [condition, setCondition] = useState('');
  const clock = rental.pickupTime && at ? `&returnTime=${at}` : '';
  const back = branch !== rental.branchId ? `&returnBranchId=${branch}` : '';
  const reading = latin(km);
  const ready = isKm(reading) && Number(reading) >= (rental.kmOut ?? 0) && returnDate !== '';
  const quote = useLoad(
    () =>
      ready
        ? api<Quote>(
            `${FLEET}/rentals/${rental.id}/quote?returnDate=${returnDate}&kmIn=${reading}${clock}${back}`,
          )
        : Promise.resolve(null),
    `${returnDate}:${ready ? reading : ''}:${clock}:${back}`,
    FLEET_ERRORS,
  );
  const { busy, error, save } = useSave(onSaved);
  const bill = quote.data;
  const deposit = bill ? Math.min(Number(bill.deposits), Number(bill.total)) : 0;
  const rest = bill ? (Number(bill.total) - deposit).toFixed(2) : '0.00';
  const amount = paid === null ? rest : latin(paid);
  const valid =
    bill &&
    (!rental.pickupTime || at !== '') &&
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
                  ...(clock ? { returnTime: at } : {}),
                  returnBranchId: branch,
                  ...(fuel ? { fuelIn: Number(fuel) } : {}),
                  ...(condition.trim() ? { conditionIn: condition.trim() } : {}),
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
        {rental.pickupTime ? (
          <Field
            label={tr('وقت الرجوع')}
            type="time"
            value={at}
            onChange={(e) => setAt(e.target.value)}
            hint={tr('وقت التسليم: {time}', { time: rental.pickupTime })}
          />
        ) : null}
        {options.branches.length > 1 ? (
          <SelectField
            label={tr('فرع الرجوع')}
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
          >
            {options.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.nameAr}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>
      <ConditionFields fuel={fuel} setFuel={setFuel} note={condition} setNote={setCondition} />
      {bill ? (
        <>
          <ul>
            <li>
              {tr('الإيجار {days} يوم', { days: bill.days })}: {money(bill.rent, options.currency)}
            </li>
            {bill.parts.length > 1 || bill.parts[0]?.unit !== 'day'
              ? bill.parts.map((p) => (
                  <li key={p.unit} className="t-muted">
                    {p.unit === 'month'
                      ? tr('{n} × سعر الشهر', { n: p.qty })
                      : p.unit === 'week'
                        ? tr('{n} × سعر الأسبوع', { n: p.qty })
                        : tr('{n} × سعر اليوم', { n: p.qty })}{' '}
                    {money(p.price, options.currency)}
                  </li>
                ))
              : null}
            {Number(bill.lateAmount) ? (
              <li>
                {tr('ساعات التأخير {hours}', { hours: bill.lateHours })}:{' '}
                {money(bill.lateAmount, options.currency)}
              </li>
            ) : null}
            {Number(bill.dropoffFee) ? (
              <li>
                {tr('رسوم التسليم في فرع آخر')}: {money(bill.dropoffFee, options.currency)}
              </li>
            ) : null}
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
            <p>
              {tr('من مبلغ الضمان المحفوظ: {amount}', { amount: formatAmount(String(deposit)) })}
            </p>
          ) : null}
          <div style={grid}>
            <Field
              label={tr('المدفوع الآن')}
              inputMode="decimal"
              value={paid ?? rest}
              onChange={(e) => setPaid(e.target.value)}
              hint={tr('المبلغ غير المدفوع يبقى على حساب العميل')}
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

/** A traffic fine that arrives after the car is back. */
export function FineDialog({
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
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [fineDate, setDate] = useState(rental.returnedOn ?? rental.endDate);
  const [useDeposit, setUseDeposit] = useState(true);
  const [taxCodeId, setTax] = useState('');
  // The same key on a retry, so a lost answer never bills the fine twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const { busy, error, save } = useSave(onSaved);
  const value = latin(amount);
  return (
    <Dialog
      title={tr('مخالفة بعد رجوع السيارة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('أصدر الفاتورة')}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/rentals/${rental.id}/fines`, {
                method: 'POST',
                body: {
                  requestId,
                  description: description.trim(),
                  amount: value,
                  fineDate,
                  useDeposit,
                  ...(taxCodeId ? { taxCodeId } : {}),
                },
              }),
            )
          }
          disabled={busy || !description.trim() || !isMoney(value) || Number(value) <= 0}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('البيان')}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <div style={grid}>
        <Field
          label={tr('المبلغ شامل الضريبة')}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Field
          label={tr('تاريخ المخالفة')}
          type="date"
          value={fineDate}
          min={rental.startDate}
          max={rental.returnedOn ?? undefined}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>
      <SelectField label={tr('الضريبة')} value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
        <option value="">{tr('ضريبة التأجير نفسها')}</option>
        {options.taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nameAr}
          </option>
        ))}
      </SelectField>
      {Number(rental.deposits) > 0 ? (
        <label className="t-row">
          <input
            type="checkbox"
            checked={useDeposit}
            onChange={(e) => setUseDeposit(e.target.checked)}
          />
          {tr('الخصم من مبلغ الضمان المحفوظ: {amount}', {
            amount: formatAmount(rental.deposits),
          })}
        </label>
      ) : null}
    </Dialog>
  );
}

/** The company's clauses, printed on every rental contract. */
export function RentalTermsDialog({
  terms,
  onClose,
  onSaved,
}: {
  terms: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [text, setText] = useState(terms ?? '');
  const { busy, error, save } = useSave(onSaved);
  return (
    <Dialog
      title={tr('شروط عقد التأجير')}
      wide
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/rental-terms`, {
                method: 'POST',
                body: { rentalTerms: text.trim() || null },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div className="t-field">
        <label className="t-label" htmlFor="rental-terms">
          {tr('تُطبع هذه الشروط في كل عقد تأجير')}
        </label>
        <textarea
          id="rental-terms"
          className="t-input"
          rows={12}
          maxLength={6000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

/** Fuel gauge and anything already on the car, at hand-over and at return. */
function ConditionFields({
  fuel,
  setFuel,
  note,
  setNote,
}: {
  fuel: string;
  setFuel: (v: string) => void;
  note: string;
  setNote: (v: string) => void;
}) {
  return (
    <div style={grid}>
      <SelectField label={tr('الوقود')} value={fuel} onChange={(e) => setFuel(e.target.value)}>
        <option value="">{tr('غير محدد')}</option>
        {FUEL.map((level, i) => (
          <option key={level} value={i}>
            {tr(level)}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('ملاحظات على حالة السيارة')}
        value={note}
        maxLength={1000}
        onChange={(e) => setNote(e.target.value)}
      />
    </div>
  );
}
