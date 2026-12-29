'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText } from '../purchases/common';
import { Alert, Field } from '../ui';
import { CLN, type Diagnosis } from './data';

export interface CodeHit {
  code: string;
  nameAr: string | null;
  nameEn: string | null;
}

/** "I10 - name", the code kept left to right inside an Arabic line. */
export const DiagnosisText = ({ d }: { d: { code: string | null; name: string } }) => (
  <>
    {d.code ? (
      <>
        <bdi dir="ltr">{d.code}</bdi>{' '}
      </>
    ) : null}
    {d.name}
  </>
);

/** What a list saves: an emptied one is sent only when something was there to remove. */
export const diagnosesBody = (list: Diagnosis[], saved: Diagnosis[] | undefined) =>
  list.length || saved?.length ? { diagnoses: list } : {};

/**
 * The diagnoses of a visit or a stage of a stay: searched by code or name, or typed without one.
 * The first added is the principal until another is chosen.
 */
export function DiagnosisEditor({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: Diagnosis[];
  onChange: (next: Diagnosis[]) => void;
  disabled?: boolean;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<CodeHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setHits([]);
    setError(null);
    const words = q.trim();
    if (words.length < 2) return;
    let stop = false;
    const wait = setTimeout(() => {
      api<CodeHit[]>(`${CLN}/diagnosis-codes?q=${encodeURIComponent(words)}`).then(
        (found) => !stop && setHits(found),
        (err) => !stop && setError(errorText(err, CLINIC_ERRORS)),
      );
    }, 250);
    return () => {
      stop = true;
      clearTimeout(wait);
    };
  }, [q]);

  function add(code: string | null, name: string) {
    if (!code || !value.some((d) => d.code === code)) {
      onChange([
        ...value,
        { code, name, kind: value.length ? 'secondary' : 'principal', certainty: 'confirmed' },
      ]);
    }
    setQ('');
  }
  const change = (at: number, next: Partial<Diagnosis>) =>
    onChange(
      value.map((d, i) => {
        if (i === at) return { ...d, ...next };
        return next.kind === 'principal' ? { ...d, kind: 'secondary' } : d;
      }),
    );

  return (
    <div role="group" aria-label={label} style={{ display: 'grid', gap: 8 }}>
      <b>{label}</b>
      {value.length ? (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
          {value.map((d, i) => (
            <li key={`${d.code ?? d.name}-${i}`} className="t-row" style={{ flexWrap: 'wrap' }}>
              <span style={{ flex: '1 1 200px', minWidth: 0 }}>
                <DiagnosisText d={d} />
              </span>
              <select
                className="t-select"
                style={{ width: 'auto' }}
                aria-label={`${tr('ترتيب التشخيص')}: ${d.name}`}
                disabled={disabled}
                value={d.kind}
                onChange={(e) => change(i, { kind: e.target.value as Diagnosis['kind'] })}
              >
                <option value="principal">{tr('رئيسي')}</option>
                <option value="secondary">{tr('ثانوي')}</option>
              </select>
              <select
                className="t-select"
                style={{ width: 'auto' }}
                aria-label={`${tr('درجة التأكد')}: ${d.name}`}
                disabled={disabled}
                value={d.certainty}
                onChange={(e) => change(i, { certainty: e.target.value as Diagnosis['certainty'] })}
              >
                <option value="confirmed">{tr('مؤكد')}</option>
                <option value="provisional">{tr('مبدئي')}</option>
              </select>
              {disabled ? null : (
                <button
                  type="button"
                  className="t-linkbtn"
                  aria-label={`${tr('حذف')}: ${d.name}`}
                  onClick={() => onChange(value.filter((_, j) => j !== i))}
                >
                  {tr('حذف')}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {disabled ? null : (
        <>
          <Field
            label={tr('إضافة تشخيص (بالرمز أو الاسم)')}
            maxLength={200}
            autoComplete="off"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {error ? <Alert tone="bad" title={error} /> : null}
          {q.trim() ? (
            <div style={{ display: 'grid', gap: 4, justifyItems: 'start' }}>
              {hits.map((h) => (
                <button
                  key={h.code}
                  type="button"
                  className="t-linkbtn"
                  style={{ textAlign: 'start' }}
                  onClick={() => add(h.code, h.nameAr ?? h.nameEn ?? h.code)}
                >
                  <DiagnosisText d={{ code: h.code, name: h.nameAr ?? h.nameEn ?? '' }} />
                </button>
              ))}
              <button type="button" className="t-linkbtn" onClick={() => add(null, q.trim())}>
                {tr('إضافة «{name}» دون رمز', { name: q.trim() })}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
