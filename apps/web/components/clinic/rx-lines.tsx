'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { describeDrug, shortQty } from '../pharmacy/data';
import { grid } from '../purchases/common';
import { Field } from '../ui';
import { CLN, type RxLine, type VisitNote } from './data';

const WORDS = [
  ['dose', 'الجرعة', 100],
  ['frequency', 'التكرار', 100],
  ['duration', 'المدة', 100],
  ['note', 'تعليمات', 300],
] as const;

const DISPENSED = {
  none: { text: 'لم تُصرف', tone: '' },
  partial: { text: 'صُرف جزء منها', tone: 'is-warn' },
  done: { text: 'صُرفت', tone: 'is-ok' },
} as const;

export interface RxRow {
  key: number;
  id?: string;
  drug: string;
  dose: string;
  frequency: string;
  duration: string;
  note: string;
  itemId: string | null;
  qty: string;
  allergyAck: boolean;
  /** Set for a saved line. */
  state?: keyof typeof DISPENSED;
}

export const emptyRow = (key: number): RxRow => ({
  key,
  drug: '',
  dose: '',
  frequency: '',
  duration: '',
  note: '',
  itemId: null,
  qty: '',
  allergyAck: false,
});

export const rowsOf = (visit: VisitNote | null): RxRow[] =>
  visit?.lines.length
    ? visit.lines.map((l, i) => ({
        key: i,
        id: l.id,
        drug: l.drug,
        dose: l.dose ?? '',
        frequency: l.frequency ?? '',
        duration: l.duration ?? '',
        note: l.note ?? '',
        itemId: l.itemId ?? null,
        qty: l.qty ? shortQty(l.qty) : '',
        allergyAck: l.allergyAck ?? false,
        state: l.state,
      }))
    : [emptyRow(0)];

export const qtyOk = (v: string) =>
  !v.trim() || (/^\d{1,9}(\.\d{1,4})?$/.test(latin(v).trim()) && Number(latin(v)) > 0);

export const lineOf = (r: RxRow): RxLine => ({
  ...(r.id ? { id: r.id } : {}),
  drug: r.drug.trim(),
  dose: r.dose.trim() || null,
  frequency: r.frequency.trim() || null,
  duration: r.duration.trim() || null,
  note: r.note.trim() || null,
  itemId: r.itemId,
  qty: latin(r.qty).trim() || null,
  allergyAck: r.allergyAck,
});

interface Found {
  itemId: string;
  name: string;
  ingredient: string;
  strength: string | null;
  form: string | null;
  qty: string;
}

function Row({
  row,
  n,
  pharmacy,
  appointmentId,
  removable,
  onChange,
  onRemove,
}: {
  row: RxRow;
  n: number;
  /** The pharmacy app is on and this user may write: medicines are suggested. */
  pharmacy: { on: boolean; suggest: boolean };
  appointmentId: string;
  removable: boolean;
  onChange: (patch: Partial<RxRow>) => void;
  onRemove: () => void;
}) {
  const locked = row.state === 'partial' || row.state === 'done';
  /** What is being typed, while suggestions are wanted for it. */
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<{ q: string; rows: Found[] } | null>(null);
  const q = typed.trim();

  useEffect(() => {
    if (q.length < 2) return;
    let stop = false;
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ q, appointmentId });
      // Suggestions are a help: the name can always be typed in full.
      api<Found[]>(`${CLN}/drugs?${query}`).then(
        (rows) => !stop && setFound({ q, rows }),
        () => undefined,
      );
    }, 300);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [q, appointmentId]);

  const shown = q.length >= 2 && found?.q === q ? found.rows : [];
  return (
    <div
      role="group"
      aria-label={tr('الدواء {n}', { n })}
      style={{ marginBottom: 12 }}
      onKeyDown={(e) => e.key === 'Escape' && setTyped('')}
      // Moving on closes the suggestions.
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setTyped('')}
    >
      <div style={grid}>
        <div>
          <Field
            label={tr('الدواء')}
            maxLength={200}
            autoComplete="off"
            disabled={locked}
            value={row.drug}
            onChange={(e) => {
              // Another name is another medicine: the link and the accepted warning go.
              onChange({ drug: e.target.value, itemId: null, allergyAck: false });
              setTyped(pharmacy.suggest ? e.target.value : '');
            }}
          />
          {shown.length ? (
            <div role="group" aria-label={tr('أدوية من الصيدلية')} style={{ display: 'grid' }}>
              {shown.map((d) => (
                <button
                  type="button"
                  key={d.itemId}
                  className="t-btn t-btn-ghost t-btn-sm"
                  style={{ justifyContent: 'start', height: 'auto', whiteSpace: 'normal' }}
                  onClick={() => {
                    onChange({ drug: d.name.slice(0, 200), itemId: d.itemId, allergyAck: false });
                    setTyped('');
                  }}
                >
                  <span style={{ textAlign: 'start' }}>
                    <bdi>{d.name}</bdi> · <bdi>{describeDrug(d)}</bdi> · {tr('المتوفر')}:{' '}
                    <bdi>{shortQty(d.qty)}</bdi>
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          {pharmacy.on && row.itemId ? (
            <div className="t-row">
              <span className="t-badge is-info">{tr('من الصيدلية')}</span>
              {!locked ? (
                <button
                  type="button"
                  className="t-linkbtn"
                  onClick={() => onChange({ itemId: null, allergyAck: false })}
                >
                  {tr('إلغاء الربط')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        {pharmacy.on ? (
          <Field
            label={tr('الكمية')}
            inputMode="decimal"
            dir="ltr"
            disabled={locked}
            value={row.qty}
            error={qtyOk(row.qty) ? null : tr('رقم غير صحيح')}
            onChange={(e) => onChange({ qty: latin(e.target.value) })}
          />
        ) : null}
        {WORDS.map(([k, label, max]) => (
          <Field
            key={k}
            label={tr(label)}
            maxLength={max}
            disabled={locked}
            value={row[k]}
            onChange={(e) => onChange({ [k]: e.target.value })}
          />
        ))}
      </div>
      <div className="t-row">
        {pharmacy.on && row.state ? (
          <span className={`t-badge ${DISPENSED[row.state].tone}`}>
            {tr(DISPENSED[row.state].text)}
          </span>
        ) : null}
        {removable && !locked ? (
          <button
            type="button"
            className="t-linkbtn"
            aria-label={tr('حذف الدواء {n}', { n })}
            onClick={onRemove}
          >
            {tr('حذف')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The prescription as it is written: one group of fields per medicine. */
export function RxLines({
  rows,
  pharmacy,
  appointmentId,
  onChange,
}: {
  rows: RxRow[];
  pharmacy: { on: boolean; suggest: boolean };
  appointmentId: string;
  onChange: (rows: RxRow[]) => void;
}) {
  return (
    <>
      {rows.map((r, i) => (
        <Row
          key={r.key}
          row={r}
          n={i + 1}
          pharmacy={pharmacy}
          appointmentId={appointmentId}
          removable={rows.length > 1}
          onChange={(patch) =>
            onChange(rows.map((x) => (x.key === r.key ? { ...x, ...patch } : x)))
          }
          onRemove={() => onChange(rows.filter((x) => x.key !== r.key))}
        />
      ))}
      {rows.length < 40 ? (
        <button
          type="button"
          className="t-btn t-btn-ghost"
          onClick={() => onChange([...rows, emptyRow(Math.max(-1, ...rows.map((r) => r.key)) + 1)])}
        >
          {tr('دواء آخر')}
        </button>
      ) : null}
    </>
  );
}
