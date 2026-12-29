'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { grid, useLoad } from '../purchases/common';
import { Alert, Field, SelectField } from '../ui';
import { CLN, type Arrival, type Consciousness, type PatientRow } from './data';
import { ARRIVAL, CONSCIOUSNESS, LEVEL_KEYS, LEVELS, type Level } from './emergency-board';

/** Finds a patient file by name, mobile or file number. */
export function PatientSearch({
  chosen,
  onChoose,
}: {
  chosen: PatientRow | null;
  onChoose: (p: PatientRow | null) => void;
}) {
  const [q, setQ] = useState('');
  const found = useLoad(
    async () =>
      chosen || q.trim().length < 2
        ? []
        : (
            await api<{ rows: PatientRow[] }>(
              `${CLN}/patients?limit=8&q=${encodeURIComponent(q.trim())}`,
            )
          ).rows,
    `${chosen?.id ?? ''}:${q.trim()}`,
    CLINIC_ERRORS,
  );
  if (chosen) {
    return (
      <p className="t-row" style={{ flexWrap: 'wrap' }}>
        <b>{chosen.name}</b> <bdi>{chosen.fileNo}</bdi>
        <button type="button" className="t-linkbtn" onClick={() => onChoose(null)}>
          {tr('غيّر المريض')}
        </button>
      </p>
    );
  }
  return (
    <>
      <Field
        label={tr('ملف المريض')}
        placeholder={tr('الاسم أو الجوال أو رقم الملف')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {found.error ? <Alert tone="bad" title={found.error} /> : null}
      <div className="t-row" style={{ flexWrap: 'wrap' }}>
        {found.data?.map((p) => (
          <button
            key={p.id}
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => onChoose(p)}
          >
            {p.name} · {p.fileNo}
          </button>
        ))}
      </div>
    </>
  );
}

export interface CaseValues {
  arrival: Arrival;
  companionName: string;
  companionPhone: string;
  complaint: string;
}
export const emptyCase: CaseValues = {
  arrival: 'walk_in',
  companionName: '',
  companionPhone: '',
  complaint: '',
};
export const PHONE = /^\+?[0-9 ()-]{6,20}$/;

export function CaseFields({
  value,
  onChange,
}: {
  value: CaseValues;
  onChange: (v: CaseValues) => void;
}) {
  const set = (patch: Partial<CaseValues>) => onChange({ ...value, ...patch });
  return (
    <>
      <SelectField
        label={tr('طريقة الوصول')}
        value={value.arrival}
        onChange={(e) => set({ arrival: e.target.value as Arrival })}
      >
        {Object.entries(ARRIVAL).map(([k, v]) => (
          <option key={k} value={k}>
            {tr(v)}
          </option>
        ))}
      </SelectField>
      <div style={grid}>
        <Field
          label={tr('اسم المرافق (اختياري)')}
          maxLength={200}
          value={value.companionName}
          onChange={(e) => set({ companionName: e.target.value })}
        />
        <Field
          label={tr('جوال المرافق (اختياري)')}
          inputMode="tel"
          dir="ltr"
          value={value.companionPhone}
          onChange={(e) => set({ companionPhone: latin(e.target.value) })}
        />
      </div>
      <div className="t-field">
        <label className="t-label" htmlFor="er-complaint">
          {tr('الشكوى')}
        </label>
        <textarea
          id="er-complaint"
          className="t-input"
          rows={3}
          maxLength={2000}
          value={value.complaint}
          onChange={(e) => set({ complaint: e.target.value })}
        />
      </div>
    </>
  );
}

export const VITALS = [
  ['bpSystolic', 'الضغط الانقباضي', 0, 300],
  ['bpDiastolic', 'الضغط الانبساطي', 0, 200],
  ['pulse', 'النبض', 0, 300],
  ['temperature', 'الحرارة', 20, 45],
  ['oxygen', 'الأكسجين %', 0, 100],
  ['respiration', 'معدل التنفس', 0, 100],
  ['pain', 'شدة الألم من 10', 0, 10],
] as const;

export interface TriageValues {
  level: Level | null;
  vitals: Record<string, string>;
  consciousness: '' | Consciousness;
  note: string;
}
export const emptyTriage: TriageValues = { level: null, vitals: {}, consciousness: '', note: '' };

export const vitalOk = (key: string, min: number, max: number, v: string) =>
  v === '' ||
  ((key === 'temperature' ? /^\d{2}(\.\d)?$/ : /^\d{1,3}$/).test(v) &&
    Number(v) >= min &&
    Number(v) <= max);

/** A level is chosen and every value typed is one the server takes. */
export const triageReady = (t: TriageValues): boolean =>
  t.level !== null && VITALS.every(([k, , min, max]) => vitalOk(k, min, max, t.vitals[k] ?? ''));

export const triageBody = (t: TriageValues) => ({
  level: t.level!,
  ...Object.fromEntries(VITALS.filter(([k]) => t.vitals[k]).map(([k]) => [k, Number(t.vitals[k])])),
  ...(t.consciousness ? { consciousness: t.consciousness } : {}),
  ...(t.note.trim() ? { note: t.note.trim() } : {}),
});

export function TriageFields({
  value,
  onChange,
}: {
  value: TriageValues;
  onChange: (v: TriageValues) => void;
}) {
  const level = value.level ? LEVELS[value.level] : null;
  return (
    <>
      <div className="t-field">
        <span className="t-label" id="er-level">
          {tr('مستوى الفرز')}
        </span>
        <div className="t-seg" role="group" aria-labelledby="er-level">
          {LEVEL_KEYS.map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={value.level === l}
              onClick={() => onChange({ ...value, level: l })}
            >
              {l} · {tr(LEVELS[l].name)}
            </button>
          ))}
        </div>
        {level ? (
          <p className="t-muted">
            {level.target
              ? tr('يراه الطبيب خلال {n} دقيقة', { n: level.target })
              : tr('يراه الطبيب فورًا')}
            {' · '}
            {tr(level.hint)}
          </p>
        ) : null}
      </div>
      <div style={grid}>
        {VITALS.map(([k, label, min, max]) => (
          <Field
            key={k}
            label={tr(label)}
            inputMode="decimal"
            dir="ltr"
            error={
              vitalOk(k, min, max, value.vitals[k] ?? '') ? null : tr('قيمة خارج الحدود المقبولة')
            }
            value={value.vitals[k] ?? ''}
            onChange={(e) =>
              onChange({ ...value, vitals: { ...value.vitals, [k]: latin(e.target.value) } })
            }
          />
        ))}
        <SelectField
          label={tr('مستوى الوعي')}
          value={value.consciousness}
          onChange={(e) =>
            onChange({ ...value, consciousness: e.target.value as TriageValues['consciousness'] })
          }
        >
          <option value="">{tr('لم يُقيَّم')}</option>
          {Object.entries(CONSCIOUSNESS).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
        </SelectField>
      </div>
      <Field
        label={tr('ملاحظة (اختياري)')}
        maxLength={1000}
        value={value.note}
        onChange={(e) => onChange({ ...value, note: e.target.value })}
      />
    </>
  );
}
