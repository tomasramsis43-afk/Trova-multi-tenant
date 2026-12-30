'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN } from './data';
import { CRITICALITY, type Criticality, type DeviceFile } from './equipment-data';

interface Options {
  branches: { id: string; nameAr: string }[];
  suppliers: { id: string; nameAr: string }[];
  assets: { id: string; code: string; name: string }[];
}

/** Adds a device to the register, or edits its file. */
export function DeviceDialog({
  device,
  onClose,
  onSaved,
}: {
  device?: DeviceFile;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const options = useLoad(() => api<Options>(`${CLN}/device-options`), '', CLINIC_ERRORS);
  const [v, setV] = useState({
    name: device?.name ?? '',
    category: device?.category ?? '',
    manufacturer: device?.manufacturer ?? '',
    model: device?.model ?? '',
    serial: device?.serial ?? '',
    branchId: device?.branchId ?? '',
    place: device?.place ?? '',
    supplierId: device?.supplierId ?? '',
    purchaseDate: device?.purchaseDate ?? '',
    warrantyUntil: device?.warrantyUntil ?? '',
    assetId: device?.assetId ?? '',
    criticality: device?.criticality ?? ('medium' as Criticality),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const branches = options.data?.branches ?? [];
  const branchId = v.branchId || (branches.length === 1 ? branches[0]!.id : '');
  const set = (key: keyof typeof v) => (e: { target: { value: string } }) =>
    setV((old) => ({ ...old, [key]: e.target.value }));

  async function save() {
    setBusy(true);
    setError(null);
    // An emptied field clears what was there.
    const body = Object.fromEntries(
      Object.entries({ ...v, branchId }).map(([k, value]) => [k, value.trim() || null]),
    );
    try {
      const res = await api<{ id?: string }>(`${CLN}/devices${device ? `/${device.id}` : ''}`, {
        method: device ? 'PATCH' : 'POST',
        body,
      });
      onSaved(device?.id ?? res.id!);
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={device ? tr('تعديل جهاز') : tr('إضافة جهاز')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() => void save()}
          disabled={busy || !v.name.trim() || !branchId}
        />
      }
    >
      {error || options.error ? <Alert tone="bad" title={(error ?? options.error)!} /> : null}
      <div style={grid}>
        <Field label={tr('اسم الجهاز')} maxLength={200} value={v.name} onChange={set('name')} />
        <Field label={tr('الفئة')} maxLength={100} value={v.category} onChange={set('category')} />
        <Field
          label={tr('الشركة المصنعة')}
          maxLength={100}
          value={v.manufacturer}
          onChange={set('manufacturer')}
        />
        <Field label={tr('الطراز')} maxLength={100} value={v.model} onChange={set('model')} />
        <Field
          label={tr('الرقم التسلسلي')}
          maxLength={100}
          value={v.serial}
          onChange={set('serial')}
        />
        <SelectField label={tr('الفرع')} value={branchId} onChange={set('branchId')}>
          <option value="">{tr('اختر')}</option>
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.nameAr}
            </option>
          ))}
        </SelectField>
        <Field label={tr('المكان')} maxLength={200} value={v.place} onChange={set('place')} />
        <SelectField label={tr('درجة الأهمية')} value={v.criticality} onChange={set('criticality')}>
          {Object.entries(CRITICALITY).map(([key, text]) => (
            <option key={key} value={key}>
              {tr(text)}
            </option>
          ))}
        </SelectField>
        <SelectField label={tr('المورد')} value={v.supplierId} onChange={set('supplierId')}>
          <option value="">{tr('بدون')}</option>
          {options.data?.suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.nameAr}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('تاريخ الشراء')}
          type="date"
          value={v.purchaseDate}
          onChange={set('purchaseDate')}
        />
        <Field
          label={tr('نهاية الضمان')}
          type="date"
          value={v.warrantyUntil}
          onChange={set('warrantyUntil')}
        />
        <SelectField label={tr('الأصل الثابت المرتبط')} value={v.assetId} onChange={set('assetId')}>
          <option value="">{tr('بدون')}</option>
          {options.data?.assets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} · {a.name}
            </option>
          ))}
        </SelectField>
      </div>
    </Dialog>
  );
}
