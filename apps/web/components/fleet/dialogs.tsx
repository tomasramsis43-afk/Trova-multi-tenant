'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { FLEET_ERRORS } from '../../lib/messages/fleet';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid } from '../purchases/common';
import type { Customer } from '../sales/data';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CustomerPick } from './customer-pick';
import {
  EXPENSE_KINDS,
  FLEET,
  type Driver,
  type ExpenseKind,
  type Options,
  type Trip,
  type Vehicle,
} from './data';

/** Sends one form; the dialog stays open with the reason when the server says no. */
export function useSave(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onSaved();
    } catch (err) {
      setError(errorText(err, FLEET_ERRORS));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

export const isMoney = (v: string) => /^\d{1,12}(\.\d{1,4})?$/.test(v);
const isKm = (v: string) => /^\d{1,8}$/.test(v);

function BranchField({
  options,
  value,
  onChange,
}: {
  options: Options;
  value: string;
  onChange: (v: string) => void;
}) {
  if (options.branches.length < 2) return null;
  return (
    <SelectField label={tr('الفرع')} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.branches.map((b) => (
        <option key={b.id} value={b.id}>
          {b.nameAr}
        </option>
      ))}
    </SelectField>
  );
}

export function VehicleDialog({
  vehicle,
  options,
  rental,
  onClose,
  onSaved,
}: {
  vehicle?: Vehicle;
  options: Options;
  /** Car rental: the car has a price per day. */
  rental?: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [branchId, setBranch] = useState(vehicle?.branchId ?? options.branches[0]?.id ?? '');
  const [plate, setPlate] = useState(vehicle?.plate ?? '');
  const [name, setName] = useState(vehicle?.name ?? '');
  const [year, setYear] = useState(vehicle?.year ? String(vehicle.year) : '');
  const [odometer, setOdometer] = useState(vehicle ? String(vehicle.odometer) : '');
  const [rate, setRate] = useState(vehicle?.dailyRate ?? '');
  const [weekly, setWeekly] = useState(vehicle?.weeklyRate ?? '');
  const [monthly, setMonthly] = useState(vehicle?.monthlyRate ?? '');
  const [late, setLate] = useState(vehicle?.lateHourRate ?? '');
  const tiers = [latin(weekly), latin(monthly), latin(late)];
  const [registration, setRegistration] = useState(vehicle?.registrationExpiry ?? '');
  const [insurance, setInsurance] = useState(vehicle?.insuranceExpiry ?? '');
  const [inspection, setInspection] = useState(vehicle?.inspectionExpiry ?? '');
  const [status, setStatus] = useState(vehicle?.status ?? 'active');
  const { busy, error, save } = useSave(onSaved);
  const km = latin(odometer);
  const daily = latin(rate);
  const y = latin(year);
  const valid =
    plate.trim() !== '' &&
    name.trim() !== '' &&
    branchId !== '' &&
    (km === '' || isKm(km)) &&
    (daily === '' || (isMoney(daily) && Number(daily) > 0)) &&
    tiers.every((v) => v === '' || (isMoney(v) && Number(v) > 0)) &&
    (y === '' || /^\d{4}$/.test(y));
  const body = {
    plate: plate.trim(),
    name: name.trim(),
    year: y ? Number(y) : null,
    ...(km ? { odometer: Number(km) } : {}),
    ...(rental
      ? {
          dailyRate: daily || null,
          weeklyRate: tiers[0] || null,
          monthlyRate: tiers[1] || null,
          lateHourRate: tiers[2] || null,
        }
      : {}),
    registrationExpiry: registration || null,
    insuranceExpiry: insurance || null,
    inspectionExpiry: inspection || null,
  };

  return (
    <Dialog
      title={vehicle ? tr('تعديل السيارة') : tr('سيارة جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              vehicle
                ? api(`${FLEET}/vehicles/${vehicle.id}`, {
                    method: 'PATCH',
                    body: { ...body, status },
                  })
                : api(`${FLEET}/vehicles`, { method: 'POST', body: { ...body, branchId } }),
            )
          }
          disabled={busy || !valid}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {vehicle ? null : <BranchField options={options} value={branchId} onChange={setBranch} />}
      <div style={grid}>
        <Field label={tr('رقم اللوحة')} value={plate} onChange={(e) => setPlate(e.target.value)} />
        <Field
          label={tr('النوع والموديل')}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label={tr('سنة الصنع')}
          inputMode="numeric"
          value={year}
          onChange={(e) => setYear(e.target.value)}
        />
        <Field
          label={tr('عداد الكيلومترات')}
          inputMode="numeric"
          value={odometer}
          onChange={(e) => setOdometer(e.target.value)}
        />
        {rental ? (
          <>
            <Field
              label={tr('سعر اليوم شامل الضريبة')}
              inputMode="decimal"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
            />
            <Field
              label={tr('سعر الأسبوع (اختياري)')}
              inputMode="decimal"
              value={weekly}
              onChange={(e) => setWeekly(e.target.value)}
            />
            <Field
              label={tr('سعر الشهر (30 يومًا، اختياري)')}
              inputMode="decimal"
              value={monthly}
              onChange={(e) => setMonthly(e.target.value)}
            />
            <Field
              label={tr('سعر ساعة التأخير (اختياري)')}
              inputMode="decimal"
              value={late}
              onChange={(e) => setLate(e.target.value)}
            />
          </>
        ) : null}
        <Field
          label={tr('انتهاء الاستمارة')}
          type="date"
          value={registration}
          onChange={(e) => setRegistration(e.target.value)}
        />
        <Field
          label={tr('انتهاء التأمين')}
          type="date"
          value={insurance}
          onChange={(e) => setInsurance(e.target.value)}
        />
        <Field
          label={tr('انتهاء الفحص الدوري')}
          type="date"
          value={inspection}
          onChange={(e) => setInspection(e.target.value)}
        />
      </div>
      {vehicle ? (
        <SelectField
          label={tr('الحالة')}
          value={status}
          onChange={(e) => setStatus(e.target.value as Vehicle['status'])}
        >
          <option value="active">{tr('في الخدمة')}</option>
          <option value="out_of_service">{tr('خارج الخدمة')}</option>
        </SelectField>
      ) : null}
    </Dialog>
  );
}

export function DriverDialog({
  driver,
  options,
  onClose,
  onSaved,
}: {
  driver?: Driver;
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [branchId, setBranch] = useState(driver?.branchId ?? options.branches[0]?.id ?? '');
  const [name, setName] = useState(driver?.name ?? '');
  const [phone, setPhone] = useState(driver?.phone ?? '');
  const [license, setLicense] = useState(driver?.licenseNumber ?? '');
  const [expiry, setExpiry] = useState(driver?.licenseExpiry ?? '');
  const [active, setActive] = useState(driver?.isActive ?? true);
  const { busy, error, save } = useSave(onSaved);
  const body = {
    name: name.trim(),
    phone: phone.trim() || null,
    licenseNumber: license.trim() || null,
    licenseExpiry: expiry || null,
  };

  return (
    <Dialog
      title={driver ? tr('تعديل السائق') : tr('سائق جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              driver
                ? api(`${FLEET}/drivers/${driver.id}`, {
                    method: 'PATCH',
                    body: { ...body, isActive: active },
                  })
                : api(`${FLEET}/drivers`, { method: 'POST', body: { ...body, branchId } }),
            )
          }
          disabled={busy || !body.name || !branchId}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {driver ? null : <BranchField options={options} value={branchId} onChange={setBranch} />}
      <Field label={tr('الاسم')} value={name} onChange={(e) => setName(e.target.value)} />
      <Field
        label={tr('الجوال')}
        inputMode="tel"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
      />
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
      {driver ? (
        <label className="t-row">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {tr('السائق يعمل معنا')}
        </label>
      ) : null}
    </Dialog>
  );
}

export function TripDialog({
  trip,
  vehicles,
  drivers,
  customers,
  onClose,
  onSaved,
}: {
  trip?: Trip;
  vehicles: Vehicle[];
  drivers: Driver[];
  customers: Customer[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [vehicleId, setVehicle] = useState(trip?.vehicleId ?? '');
  const [driverId, setDriver] = useState(trip?.driverId ?? '');
  const [customerId, setCustomer] = useState(trip?.customerId ?? '');
  const [origin, setOrigin] = useState(trip?.origin ?? '');
  const [destination, setDestination] = useState(trip?.destination ?? '');
  const [cargo, setCargo] = useState(trip?.cargo ?? '');
  const [tripDate, setDate] = useState(trip?.tripDate ?? today());
  const [price, setPrice] = useState(trip?.price ?? '');
  const { busy, error, save } = useSave(onSaved);
  const vehicle = vehicles.find((v) => v.id === vehicleId);
  const mine = drivers.filter(
    (d) => (d.isActive && d.branchId === vehicle?.branchId) || d.id === trip?.driverId,
  );
  const value = latin(price);
  const valid =
    vehicleId &&
    driverId &&
    customerId &&
    origin.trim() &&
    destination.trim() &&
    tripDate &&
    isMoney(value);
  const body = {
    vehicleId,
    driverId,
    customerId,
    origin: origin.trim(),
    destination: destination.trim(),
    cargo: cargo.trim() || null,
    tripDate,
    price: value,
  };

  return (
    <Dialog
      title={trip ? tr('تعديل الرحلة') : tr('رحلة جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              trip
                ? api(`${FLEET}/trips/${trip.id}`, { method: 'PATCH', body })
                : api(`${FLEET}/trips`, { method: 'POST', body }),
            )
          }
          disabled={busy || !valid}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <CustomerPick customers={customers} value={customerId} onChange={setCustomer} />
      <div style={grid}>
        <Field label={tr('من')} value={origin} onChange={(e) => setOrigin(e.target.value)} />
        <Field
          label={tr('إلى')}
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
        />
        <SelectField
          label={tr('السيارة')}
          value={vehicleId}
          onChange={(e) => setVehicle(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {vehicles
            .filter((v) => v.status === 'active' || v.id === vehicleId)
            .map((v) => (
              <option key={v.id} value={v.id}>
                {v.plate} {v.name}
              </option>
            ))}
        </SelectField>
        <SelectField
          label={tr('السائق')}
          value={driverId}
          onChange={(e) => setDriver(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {mine.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('التاريخ')}
          type="date"
          value={tripDate}
          onChange={(e) => setDate(e.target.value)}
        />
        <Field
          label={tr('سعر الرحلة قبل الضريبة')}
          inputMode="decimal"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        />
      </div>
      <Field label={tr('الحمولة')} value={cargo} onChange={(e) => setCargo(e.target.value)} />
    </Dialog>
  );
}

/** Starting and delivering: the odometer is optional. */
export function MoveDialog({
  trip,
  status,
  onClose,
  onSaved,
}: {
  trip: Trip;
  status: 'started' | 'delivered';
  onClose: () => void;
  onSaved: () => void;
}) {
  const [odometer, setOdometer] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const km = latin(odometer);
  return (
    <Dialog
      title={status === 'started' ? tr('خروج الرحلة') : tr('تسليم الرحلة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تأكيد')}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/trips/${trip.id}/status`, {
                method: 'POST',
                body: { status, ...(km ? { odometer: Number(km) } : {}) },
              }),
            )
          }
          disabled={busy || (km !== '' && !isKm(km))}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('قراءة العداد (اختياري)')}
        inputMode="numeric"
        value={odometer}
        onChange={(e) => setOdometer(e.target.value)}
      />
    </Dialog>
  );
}

export function InvoiceDialog({
  trips,
  options,
  onClose,
  onSaved,
}: {
  trips: Trip[];
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [taxCodeId, setTax] = useState(
    options.saleTaxId ??
      (options.taxCodes.find((t) => Number(t.rate) > 0) ?? options.taxCodes[0])?.id ??
      '',
  );
  const { busy, error, save } = useSave(onSaved);
  return (
    <Dialog
      title={tr('فاتورة {n} رحلة لـ {name}', { n: trips.length, name: trips[0]!.customer })}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('إصدار الفاتورة')}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/trips/invoice`, {
                method: 'POST',
                body: { tripIds: trips.map((t) => t.id), taxCodeId },
              }),
            )
          }
          disabled={busy || !taxCodeId}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <SelectField label={tr('الضريبة')} value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
        {options.taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nameAr}
          </option>
        ))}
      </SelectField>
    </Dialog>
  );
}

export function ExpenseDialog({
  vehicle,
  options,
  trips,
  onClose,
  onSaved,
}: {
  vehicle: Vehicle;
  options: Options;
  trips: Trip[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const cash = options.accounts.filter((a) => a.type === 'asset');
  const spent = options.accounts.filter((a) => a.type === 'expense');
  const [kind, setKind] = useState<ExpenseKind>('fuel');
  const [total, setTotal] = useState('');
  const [date, setDate] = useState(today());
  const [cashId, setCash] = useState(cash[0]?.id ?? '');
  const [expenseId, setExpense] = useState('');
  const [taxCodeId, setTax] = useState('');
  const [tripId, setTrip] = useState('');
  const [odometer, setOdometer] = useState('');
  // The same key on a retry, so a lost answer never records the money twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const { busy, error, save } = useSave(onSaved);
  const value = latin(total);
  const km = latin(odometer);
  const valid = isMoney(value) && Number(value) > 0 && cashId && expenseId && (!km || isKm(km));

  return (
    <Dialog
      title={tr('مصروف على {plate}', { plate: vehicle.plate })}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/vehicles/${vehicle.id}/expenses`, {
                method: 'POST',
                body: {
                  requestId,
                  kind,
                  date,
                  total: value,
                  cashAccountId: cashId,
                  expenseAccountId: expenseId,
                  ...(taxCodeId ? { taxCodeId } : {}),
                  ...(tripId ? { tripId } : {}),
                  ...(km ? { odometer: Number(km) } : {}),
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
        <SelectField
          label={tr('نوع المصروف')}
          value={kind}
          onChange={(e) => setKind(e.target.value as ExpenseKind)}
        >
          {Object.entries(EXPENSE_KINDS).map(([k, name]) => (
            <option key={k} value={k}>
              {tr(name)}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('المبلغ شامل الضريبة')}
          inputMode="decimal"
          value={total}
          onChange={(e) => setTotal(e.target.value)}
        />
        <Field
          label={tr('التاريخ')}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <SelectField label={tr('دُفع من')} value={cashId} onChange={(e) => setCash(e.target.value)}>
          {cash.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} {a.nameAr}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('حساب المصروف')}
          value={expenseId}
          onChange={(e) => setExpense(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {spent.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} {a.nameAr}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('الضريبة')}
          value={taxCodeId}
          onChange={(e) => setTax(e.target.value)}
        >
          <option value="">{tr('بدون')}</option>
          {options.taxCodes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.nameAr}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('على رحلة (اختياري)')}
          value={tripId}
          onChange={(e) => setTrip(e.target.value)}
        >
          <option value="">{tr('بدون')}</option>
          {trips
            .filter((t) => t.status !== 'cancelled')
            .slice(0, 50)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.number} {t.origin} ← {t.destination}
              </option>
            ))}
        </SelectField>
        <Field
          label={tr('قراءة العداد (اختياري)')}
          inputMode="numeric"
          value={odometer}
          onChange={(e) => setOdometer(e.target.value)}
        />
      </div>
    </Dialog>
  );
}
