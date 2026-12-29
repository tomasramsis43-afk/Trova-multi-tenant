'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, GENDER, type ClinicTest, type TestItem } from './data';
import { fromDays, toDays, type AgeUnit } from './lab-values';

const BOUNDS = [
  ['low', 'الحد الأدنى الطبيعي'],
  ['high', 'الحد الأعلى الطبيعي'],
  ['criticalLow', 'الحد الأدنى الحرج'],
  ['criticalHigh', 'الحد الأعلى الحرج'],
] as const;
type BoundKey = (typeof BOUNDS)[number][0];

const UNITS: Record<AgeUnit, string> = { day: 'يوم', month: 'شهر', year: 'سنة' };

interface Age {
  n: string;
  unit: AgeUnit;
}
type RangeRow = Record<BoundKey, string> & {
  key: number;
  gender: '' | 'male' | 'female';
  from: Age;
  to: Age;
};
interface ItemRow {
  key: number;
  name: string;
  unit: string;
  kind: 'number' | 'text';
  normalText: string;
  ranges: RangeRow[];
}

let nextKey = 1;
const age = (days: number | null): Age => {
  if (days === null) return { n: '', unit: 'year' };
  const a = fromDays(days);
  return { n: String(a.n), unit: a.unit };
};
const emptyRange = (): RangeRow => ({
  key: nextKey++,
  gender: '',
  from: age(null),
  to: age(null),
  low: '',
  high: '',
  criticalLow: '',
  criticalHigh: '',
});
const emptyItem = (): ItemRow => ({
  key: nextKey++,
  name: '',
  unit: '',
  kind: 'number',
  normalText: '',
  ranges: [],
});

const rowsOf = (items: TestItem[]): ItemRow[] =>
  items.map((i) => ({
    key: nextKey++,
    name: i.name,
    unit: i.unit ?? '',
    kind: i.kind,
    normalText: i.normalText ?? '',
    ranges: i.ranges.map((r) => ({
      key: nextKey++,
      gender: r.gender ?? '',
      from: age(r.minDays),
      to: age(r.maxDays),
      low: r.low ?? '',
      high: r.high ?? '',
      criticalLow: r.criticalLow ?? '',
      criticalHigh: r.criticalHigh ?? '',
    })),
  }));

const okAge = (a: Age) => a.n === '' || /^\d{1,4}$/.test(a.n);
const okBound = (v: string) => v === '' || /^-?\d{1,12}(\.\d{1,6})?$/.test(v);
const okRange = (r: RangeRow) =>
  okAge(r.from) &&
  okAge(r.to) &&
  BOUNDS.every(([k]) => okBound(r[k])) &&
  BOUNDS.some(([k]) => r[k] !== '');

/** What one test measures, with its normal and critical limits. */
export function TestItemsDialog({
  test,
  onClose,
  onSaved,
}: {
  test: ClinicTest;
  onClose: () => void;
  onSaved: () => void;
}) {
  const items = useLoad(
    () => api<TestItem[]>(`${CLN}/tests/${test.id}/items`),
    test.id,
    CLINIC_ERRORS,
  );
  if (!items.data) {
    return (
      <Dialog title={test.name} onClose={onClose} footer={null}>
        <Pending error={items.error} retry={items.reload} />
      </Dialog>
    );
  }
  return <ItemsForm test={test} items={items.data} onClose={onClose} onSaved={onSaved} />;
}

function ItemsForm({
  test,
  items,
  onClose,
  onSaved,
}: {
  test: ClinicTest;
  items: TestItem[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [rows, setRows] = useState<ItemRow[]>(() => rowsOf(items));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = rows.every((i) => i.name.trim() && (i.kind === 'text' || i.ranges.every(okRange)));
  const change = (key: number, next: Partial<ItemRow>) =>
    setRows((all) => all.map((i) => (i.key === key ? { ...i, ...next } : i)));

  async function submit() {
    setBusy(true);
    setError(null);
    const days = (a: Age) => (a.n === '' ? null : toDays(Number(a.n), a.unit));
    try {
      await api(`${CLN}/tests/${test.id}/items`, {
        method: 'PUT',
        body: {
          items: rows.map((i) => ({
            name: i.name.trim(),
            unit: i.unit.trim() || null,
            kind: i.kind,
            normalText: i.normalText.trim() || null,
            ranges:
              i.kind === 'text'
                ? []
                : i.ranges.map((r) => ({
                    gender: r.gender || null,
                    minDays: days(r.from),
                    maxDays: days(r.to),
                    low: r.low || null,
                    high: r.high || null,
                    criticalLow: r.criticalLow || null,
                    criticalHigh: r.criticalHigh || null,
                  })),
          })),
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={tr('بنود الفحص: {name}', { name: test.name })}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p className="t-muted">{tr('النتائج المسجلة من قبل لا تتغير بتعديل البنود أو المعدلات.')}</p>
      {rows.map((i, n) => (
        <fieldset key={i.key} className="t-panel">
          <legend>{tr('بند {n}', { n: n + 1 })}</legend>
          <div className="t-panel-b">
            <div style={grid}>
              <Field
                label={tr('اسم البند')}
                maxLength={100}
                value={i.name}
                onChange={(e) => change(i.key, { name: e.target.value })}
              />
              <Field
                label={tr('الوحدة')}
                maxLength={40}
                dir="ltr"
                value={i.unit}
                onChange={(e) => change(i.key, { unit: e.target.value })}
              />
              <SelectField
                label={tr('نوع القيمة')}
                value={i.kind}
                onChange={(e) => change(i.key, { kind: e.target.value as ItemRow['kind'] })}
              >
                <option value="number">{tr('رقمية')}</option>
                <option value="text">{tr('نصية')}</option>
              </SelectField>
              <Field
                label={tr('الوصف الطبيعي (اختياري)')}
                maxLength={200}
                value={i.normalText}
                onChange={(e) => change(i.key, { normalText: e.target.value })}
              />
            </div>
            {i.kind === 'number'
              ? i.ranges.map((r) => (
                  <RangeFields
                    key={r.key}
                    range={r}
                    onChange={(next) =>
                      change(i.key, {
                        ranges: i.ranges.map((x) => (x.key === r.key ? { ...x, ...next } : x)),
                      })
                    }
                    onRemove={() =>
                      change(i.key, { ranges: i.ranges.filter((x) => x.key !== r.key) })
                    }
                  />
                ))
              : null}
            <div className="t-row">
              {i.kind === 'number' && i.ranges.length < 20 ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  onClick={() => change(i.key, { ranges: [...i.ranges, emptyRange()] })}
                >
                  {tr('إضافة معدل طبيعي')}
                </button>
              ) : null}
              <button
                type="button"
                className="t-linkbtn"
                onClick={() => setRows(rows.filter((x) => x.key !== i.key))}
              >
                {tr('حذف البند')}
              </button>
            </div>
          </div>
        </fieldset>
      ))}
      {rows.length < 60 ? (
        <button
          type="button"
          className="t-btn t-btn-secondary"
          onClick={() => setRows([...rows, emptyItem()])}
        >
          {tr('إضافة بند')}
        </button>
      ) : null}
    </Dialog>
  );
}

function RangeFields({
  range: r,
  onChange,
  onRemove,
}: {
  range: RangeRow;
  onChange: (next: Partial<RangeRow>) => void;
  onRemove: () => void;
}) {
  const ageField = (side: 'from' | 'to', label: string) => (
    <div className="t-row" style={{ alignItems: 'end' }}>
      <Field
        label={label}
        inputMode="numeric"
        dir="ltr"
        value={r[side].n}
        onChange={(e) => onChange({ [side]: { ...r[side], n: latin(e.target.value) } })}
      />
      <SelectField
        label={tr('وحدة العمر')}
        value={r[side].unit}
        onChange={(e) => onChange({ [side]: { ...r[side], unit: e.target.value as AgeUnit } })}
      >
        {Object.entries(UNITS).map(([k, v]) => (
          <option key={k} value={k}>
            {tr(v)}
          </option>
        ))}
      </SelectField>
    </div>
  );
  return (
    <div style={{ ...grid, borderTop: '1px solid var(--line, #ddd)', paddingTop: 8 }}>
      <SelectField
        label={tr('الجنس')}
        value={r.gender}
        onChange={(e) => onChange({ gender: e.target.value as RangeRow['gender'] })}
      >
        <option value="">{tr('الجميع')}</option>
        {Object.entries(GENDER).map(([k, v]) => (
          <option key={k} value={k}>
            {tr(v)}
          </option>
        ))}
      </SelectField>
      {ageField('from', tr('من عمر'))}
      {ageField('to', tr('إلى ما قبل عمر'))}
      {BOUNDS.map(([k, label]) => (
        <Field
          key={k}
          label={tr(label)}
          inputMode="decimal"
          dir="ltr"
          value={r[k]}
          onChange={(e) => onChange({ [k]: latin(e.target.value) })}
        />
      ))}
      <button type="button" className="t-linkbtn" onClick={onRemove}>
        {tr('حذف المعدل')}
      </button>
    </div>
  );
}
