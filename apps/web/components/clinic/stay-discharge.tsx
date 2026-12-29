'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText, grid } from '../purchases/common';
import { Alert, Field, SelectField } from '../ui';
import { CLN, CONDITION, noReturn, type Condition, type Diagnosis, type Stay } from './data';
import { DiagnosisEditor, DiagnosisText } from './diagnoses';

const AREAS = [
  ['summary', 'مسار العلاج'],
  ['instructions', 'تعليمات بعد الخروج'],
  ['dischargeMeds', 'الأدوية بعد الخروج'],
] as const;

async function put(path: string, body: object): Promise<string | null> {
  try {
    await api(`${CLN}/${path}`, { method: 'PUT', body });
    return null;
  } catch (err) {
    return errorText(err, CLINIC_ERRORS);
  }
}

/** Admission and discharge diagnoses and the discharge summary, drafted or finished later. */
export function StayDischarge({
  stay,
  canWrite,
  onSaved,
}: {
  stay: Stay;
  canWrite: boolean;
  onSaved: () => void;
}) {
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <StageDiagnoses
        stay={stay}
        stage="admission"
        label={tr('تشخيص الدخول')}
        canWrite={canWrite}
        onSaved={onSaved}
      />
      <StageDiagnoses
        stay={stay}
        stage="discharge"
        label={tr('تشخيص الخروج')}
        canWrite={canWrite}
        onSaved={onSaved}
      />
      <Summary stay={stay} canWrite={canWrite} onSaved={onSaved} />
    </div>
  );
}

function StageDiagnoses({
  stay,
  stage,
  label,
  canWrite,
  onSaved,
}: {
  stay: Stay;
  stage: 'admission' | 'discharge';
  label: string;
  canWrite: boolean;
  onSaved: () => void;
}) {
  const saved: Diagnosis[] = stay.diagnoses?.[stage] ?? [];
  const [list, setList] = useState<Diagnosis[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    const failed = await put(`admissions/${stay.id}/diagnoses`, { stage, diagnoses: list });
    setError(failed);
    if (!failed) {
      setList(null);
      onSaved();
    }
    setBusy(false);
  }

  return (
    <section className="t-panel">
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        {canWrite ? (
          <>
            <DiagnosisEditor label={label} value={list ?? saved} onChange={setList} />
            {error ? <Alert tone="bad" title={error} /> : null}
            <button
              type="button"
              className="t-btn t-btn-secondary"
              style={{ justifySelf: 'start' }}
              disabled={busy || !list}
              onClick={() => void save()}
            >
              {tr('حفظ التشخيص')}
            </button>
          </>
        ) : (
          <>
            <b>{label}</b>
            {saved.length ? (
              saved.map((d, i) => (
                <div key={i}>
                  <DiagnosisText d={d} />
                </div>
              ))
            ) : (
              <p className="t-muted">{tr('لم يُسجل شيء بعد.')}</p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function Summary({
  stay,
  canWrite,
  onSaved,
}: {
  stay: Stay;
  canWrite: boolean;
  onSaved: () => void;
}) {
  const before: Record<string, string> = {
    summary: stay.summary ?? '',
    instructions: stay.instructions ?? '',
    dischargeMeds: stay.dischargeMeds ?? '',
    condition: stay.condition ?? '',
    followUpDate: stay.followUpDate ?? '',
  };
  /** Only what was changed is sent: another writer's words in other fields stay. */
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const value = (k: string) => edits[k] ?? before[k]!;
  const edit = (k: string, v: string) => {
    setSaved(false);
    setEdits({ ...edits, [k]: v });
  };
  const condition = value('condition') as Condition | '';
  const changed = Object.entries(edits).filter(([k, v]) => v.trim() !== before[k]);

  async function save() {
    setBusy(true);
    const failed = await put(
      `admissions/${stay.id}/discharge-summary`,
      Object.fromEntries(changed.map(([k, v]) => [k, v.trim() || null])),
    );
    setError(failed);
    if (!failed) {
      setEdits({});
      setSaved(true);
      onSaved();
    }
    setBusy(false);
  }

  return (
    <section className="t-panel" aria-labelledby="h-summary">
      <div className="t-panel-h">
        <h2 id="h-summary">{tr('ملخص الخروج')}</h2>
      </div>
      <fieldset
        className="t-panel-b"
        disabled={!canWrite}
        style={{ border: 0, margin: 0, minWidth: 0, display: 'grid', gap: 12 }}
      >
        {stay.dischargedDay ? (
          <p className="t-muted">
            {tr('تاريخ الخروج')}: <bdi>{formatDate(stay.dischargedDay)}</bdi>
          </p>
        ) : null}
        {AREAS.map(([k, label]) => (
          <div key={k} className="t-field">
            <label className="t-label" htmlFor={`stay-${k}`}>
              {tr(label)}
            </label>
            <textarea
              id={`stay-${k}`}
              className="t-input"
              rows={4}
              maxLength={4000}
              value={value(k)}
              onChange={(e) => edit(k, e.target.value)}
            />
          </div>
        ))}
        <div style={grid}>
          <SelectField
            label={tr('الحالة عند الخروج')}
            value={condition}
            onChange={(e) => edit('condition', e.target.value)}
          >
            <option value="">{tr('غير محددة')}</option>
            {Object.entries(CONDITION).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </SelectField>
          {noReturn(condition) ? null : (
            <Field
              label={tr('موعد المتابعة (اختياري)')}
              type="date"
              value={value('followUpDate')}
              onChange={(e) => edit('followUpDate', e.target.value)}
            />
          )}
        </div>
        {error ? <Alert tone="bad" title={error} /> : null}
        {saved ? <Alert tone="info" title={tr('تم الحفظ')} /> : null}
        {canWrite ? (
          <button
            type="button"
            className="t-btn t-btn-primary"
            style={{ justifySelf: 'start' }}
            disabled={busy || !changed.length}
            onClick={() => void save()}
          >
            {tr('حفظ الملخص')}
          </button>
        ) : null}
      </fieldset>
    </section>
  );
}
