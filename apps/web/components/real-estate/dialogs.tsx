'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../lib/messages/real-estate';
import { latin } from '../inventory/common';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { RE, UNIT_KINDS, type Owner, type Property, type Unit } from './data';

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
      setError(errorText(err, REAL_ESTATE_ERRORS));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

export const money = (v: string) => /^(\d{1,12}(\.\d{1,4})?)?$/.test(v);

export function PropertyDialog({
  property,
  branches,
  owners,
  onClose,
  onSaved,
}: {
  property?: Property;
  branches: { id: string; nameAr: string }[];
  owners: Owner[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(property?.name ?? '');
  const [address, setAddress] = useState(property?.address ?? '');
  const [branchId, setBranch] = useState(property?.branchId ?? branches[0]?.id ?? '');
  const [ownerId, setOwner] = useState(property?.ownerId ?? '');
  const [ownerName, setOwnerName] = useState('');
  const [fee, setFee] = useState(property?.feePercent ?? '0');
  const { busy, error, save } = useSave(onSaved);
  const percent = latin(fee);
  const valid =
    name.trim() !== '' &&
    branchId !== '' &&
    (ownerId !== 'new' || ownerName.trim() !== '') &&
    /^\d{1,3}(\.\d{1,2})?$/.test(percent) &&
    Number(percent) <= 100;

  const submit = () =>
    save(async () => {
      const owner =
        ownerId === 'new'
          ? (
              await api<{ id: string }>(`${RE}/owners`, {
                method: 'POST',
                body: { name: ownerName.trim() },
              })
            ).id
          : ownerId || null;
      const body = {
        name: name.trim(),
        address: address.trim() || null,
        ownerId: owner,
        ...(owner ? { feePercent: percent } : {}),
      };
      await api(property ? `${RE}/properties/${property.id}` : `${RE}/properties`, {
        method: property ? 'PATCH' : 'POST',
        body: property ? body : { ...body, branchId },
      });
    });

  return (
    <Dialog
      title={property ? tr('تعديل العقار') : tr('عقار جديد')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void submit()} disabled={busy || !valid} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field label={tr('اسم العقار')} value={name} onChange={(e) => setName(e.target.value)} />
      <Field
        label={tr('العنوان (اختياري)')}
        value={address}
        onChange={(e) => setAddress(e.target.value)}
      />
      {!property && branches.length > 1 ? (
        <SelectField
          label={tr('الفرع')}
          value={branchId}
          onChange={(e) => setBranch(e.target.value)}
        >
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.nameAr}
            </option>
          ))}
        </SelectField>
      ) : null}
      <SelectField
        label={tr('مالك العقار')}
        value={ownerId}
        onChange={(e) => setOwner(e.target.value)}
      >
        <option value="">{tr('ملك الشركة')}</option>
        {owners.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
        <option value="new">{tr('مالك جديد')}</option>
      </SelectField>
      {ownerId === 'new' ? (
        <Field
          label={tr('اسم المالك')}
          value={ownerName}
          onChange={(e) => setOwnerName(e.target.value)}
        />
      ) : null}
      {ownerId ? (
        <Field
          label={tr('عمولة الإدارة %')}
          inputMode="decimal"
          value={fee}
          onChange={(e) => setFee(e.target.value)}
        />
      ) : null}
    </Dialog>
  );
}

export function UnitDialog({
  propertyId,
  unit,
  onClose,
  onSaved,
}: {
  propertyId: string;
  unit?: Unit;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [code, setCode] = useState(unit?.code ?? '');
  const [many, setMany] = useState(false);
  const [prefix, setPrefix] = useState('');
  const [start, setStart] = useState('101');
  const [count, setCount] = useState('10');
  const [kind, setKind] = useState<Unit['kind']>(unit?.kind ?? 'residential');
  const [floor, setFloor] = useState(unit?.floor ?? '');
  const [area, setArea] = useState(unit?.area ?? '');
  const [rent, setRent] = useState(unit?.defaultRent ?? '');
  const [active, setActive] = useState(unit?.isActive ?? true);
  const { busy, error, save } = useSave(onSaved);
  const size = latin(area);
  const price = latin(rent);
  const first = latin(start);
  const total = latin(count);
  const named = many
    ? /^\d{1,5}$/.test(first) && /^\d{1,3}$/.test(total) && +total >= 1 && +total <= 200
    : code.trim() !== '';
  const valid = named && /^(\d{1,8}(\.\d{1,2})?)?$/.test(size) && money(price);

  const submit = () =>
    save(() => {
      const shared = {
        kind,
        floor: floor.trim() || null,
        area: size || null,
        defaultRent: price || null,
      };
      if (many) {
        return api(`${RE}/properties/${propertyId}/units/bulk`, {
          method: 'POST',
          body: { ...shared, prefix: prefix.trim(), start: Number(first), count: Number(total) },
        });
      }
      const body = { code: code.trim(), ...shared };
      return api(unit ? `${RE}/units/${unit.id}` : `${RE}/properties/${propertyId}/units`, {
        method: unit ? 'PATCH' : 'POST',
        body: unit ? { ...body, isActive: active } : body,
      });
    });

  return (
    <Dialog
      title={unit ? tr('تعديل الوحدة') : tr('وحدة جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void submit()} disabled={busy || !valid} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {unit ? null : (
        <label className="t-check">
          <input type="checkbox" checked={many} onChange={(e) => setMany(e.target.checked)} />
          {tr('إضافة عدة وحدات مرة واحدة')}
        </label>
      )}
      {many ? (
        <>
          <Field
            label={tr('بادئة الرقم (اختياري)')}
            value={prefix}
            maxLength={20}
            onChange={(e) => setPrefix(e.target.value)}
          />
          <Field
            label={tr('أول رقم')}
            inputMode="numeric"
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
          <Field
            label={tr('عدد الوحدات')}
            inputMode="numeric"
            value={count}
            onChange={(e) => setCount(e.target.value)}
          />
        </>
      ) : (
        <Field label={tr('رقم الوحدة')} value={code} onChange={(e) => setCode(e.target.value)} />
      )}
      <SelectField
        label={tr('النوع')}
        value={kind}
        onChange={(e) => setKind(e.target.value as Unit['kind'])}
      >
        {Object.entries(UNIT_KINDS).map(([k, v]) => (
          <option key={k} value={k}>
            {tr(v)}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('الدور (اختياري)')}
        value={floor}
        onChange={(e) => setFloor(e.target.value)}
      />
      <Field
        label={tr('المساحة بالمتر (اختياري)')}
        inputMode="decimal"
        value={area}
        onChange={(e) => setArea(e.target.value)}
      />
      <Field
        label={tr('الإيجار المعتاد للدفعة (اختياري)')}
        inputMode="decimal"
        value={rent}
        onChange={(e) => setRent(e.target.value)}
      />
      {unit ? (
        <label className="t-check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {tr('متاحة للتأجير')}
        </label>
      ) : null}
    </Dialog>
  );
}
