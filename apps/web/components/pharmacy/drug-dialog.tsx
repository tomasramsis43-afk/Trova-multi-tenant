'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { journeyOf, pricesWithTax } from '../../lib/journey';
import { tr } from '../../lib/i18n';
import { PHARMACY_ERRORS } from '../../lib/messages/pharmacy';
import { parseAmount } from '../../lib/pos/amount';
import { useSession } from '../../lib/session';
import { createItem } from '../journey/quick-item';
import { DialogButtons, errorText, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { PHARM, type Drug } from './data';

/**
 * A medicine: a new one (its item is opened with batches and expiry), or the details of an item
 * already in the list.
 */
export function DrugDialog({
  drug,
  onClose,
  onSaved,
}: {
  /** Absent for a new medicine. */
  drug?: Drug;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const gross = pricesWithTax(access.company.sector) || journeyOf(access.company.sector) === null;
  const [form, setForm] = useState({
    name: drug?.name ?? '',
    barcode: '',
    price: '',
    ingredient: drug?.ingredient ?? '',
    strength: drug?.strength ?? '',
    form: drug?.form ?? '',
    manufacturer: drug?.manufacturer ?? '',
    prescription: drug?.prescription ?? false,
    controlled: drug?.controlled ?? false,
    scanUnit: drug?.scanUnit ?? '',
  });
  // Only an item that has other units has a choice to make.
  const units = useLoad(
    () =>
      drug
        ? api<{ unit: string; factor: string }[]>(`/v1/inventory/items/${drug.itemId}/units`)
        : Promise.resolve([]),
    drug?.itemId ?? '',
  );
  const packs = (units.data ?? []).filter((u) => /^\d+$/.test(u.factor) && Number(u.factor) > 1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const price = form.price.trim() ? parseAmount(form.price) : null;
  const badPrice = Boolean(form.price.trim()) && price === null;
  const valid = Boolean(form.ingredient.trim() && (drug || (form.name.trim() && !badPrice)));
  /** Set once the item is made, so a second try after a failure does not make it twice. */
  const [made, setMade] = useState<string | null>(null);
  /** The same on every try: a lost answer finds the item again instead of adding another. */
  const [requestId] = useState(() => crypto.randomUUID());

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      let itemId = drug?.itemId ?? made;
      if (!itemId) {
        const { taxCodeId: tax } = await api<{ taxCodeId: string | null }>(`${PHARM}/sale-tax`);
        if (price !== null && !tax) throw new ApiError(400, 'TAX_CODE_NOT_FOUND', {});
        itemId = await createItem(
          form.name.trim(),
          gross && price !== null ? { gross: price } : (price ?? ''),
          form.barcode.trim(),
          tax ?? '',
          'M',
          requestId,
          undefined,
          true,
          'batch',
        );
        setMade(itemId);
      }
      await api(`${PHARM}/drugs/${itemId}`, {
        method: 'PUT',
        body: {
          ingredient: form.ingredient.trim(),
          strength: form.strength.trim() || null,
          form: form.form.trim() || null,
          manufacturer: form.manufacturer.trim() || null,
          prescription: form.prescription,
          controlled: form.controlled,
          scanUnit: form.scanUnit || null,
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, PHARMACY_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={drug ? tr('بيانات الدواء') : tr('دواء جديد')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        {drug ? (
          <p>
            <b>{drug.name}</b>
          </p>
        ) : (
          <>
            <Field
              label={tr('اسم الدواء التجاري')}
              maxLength={200}
              value={form.name}
              readOnly={made !== null}
              onChange={(e) => set({ name: e.target.value })}
            />
            <Field
              label={tr('سعر البيع (اختياري)')}
              hint={gross ? tr('السعر شامل الضريبة، ويحسبها البرنامج تلقائيًا.') : undefined}
              error={badPrice ? tr('رقم غير صحيح') : null}
              inputMode="decimal"
              dir="ltr"
              value={form.price}
              readOnly={made !== null}
              onChange={(e) => set({ price: e.target.value })}
            />
            <Field
              label={tr('الباركود (اختياري)')}
              dir="ltr"
              maxLength={64}
              value={form.barcode}
              readOnly={made !== null}
              onChange={(e) => set({ barcode: e.target.value })}
            />
          </>
        )}
        <Field
          label={tr('المادة الفعالة')}
          hint={tr('تُعرف البدائل من تطابق المادة الفعالة، فاكتبها بالصيغة نفسها كل مرة.')}
          maxLength={200}
          value={form.ingredient}
          onChange={(e) => set({ ingredient: e.target.value })}
        />
        <Field
          label={tr('التركيز (اختياري)')}
          maxLength={60}
          value={form.strength}
          onChange={(e) => set({ strength: e.target.value })}
        />
        <SelectField
          label={tr('الشكل الدوائي')}
          value={form.form}
          onChange={(e) => set({ form: e.target.value })}
        >
          <option value="">{tr('غير محدد')}</option>
          {[...new Set([...FORMS, ...(form.form ? [form.form] : [])])].map((f) => (
            <option key={f} value={f}>
              {tr(f)}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('الشركة المصنعة (اختياري)')}
          maxLength={120}
          value={form.manufacturer}
          onChange={(e) => set({ manufacturer: e.target.value })}
        />
        {packs.length ? (
          <SelectField
            label={tr('المضاف في الكاشير عند المسح')}
            value={form.scanUnit}
            onChange={(e) => set({ scanUnit: e.target.value })}
          >
            <option value="">{tr('الوحدة الأساسية')}</option>
            {packs.map((u) => (
              <option key={u.unit} value={u.unit}>
                {u.unit} ({u.factor})
              </option>
            ))}
          </SelectField>
        ) : null}
        <label className="t-check">
          <input
            type="checkbox"
            checked={form.prescription}
            disabled={form.controlled}
            onChange={(e) => set({ prescription: e.target.checked })}
          />
          {tr('يصرف بوصفة طبية')}
        </label>
        <label className="t-check">
          <input
            type="checkbox"
            checked={form.controlled}
            onChange={(e) =>
              set({
                controlled: e.target.checked,
                ...(e.target.checked ? { prescription: true } : {}),
              })
            }
          />
          {tr('دواء مراقب (يُقيَّد في سجل الأدوية المراقبة)')}
        </label>
      </div>
    </Dialog>
  );
}

const FORMS = [
  'أقراص',
  'كبسولات',
  'شراب',
  'معلق',
  'قطرة',
  'مرهم أو كريم',
  'حقن',
  'لبوس',
  'بخاخ',
  'مستلزم طبي',
];
