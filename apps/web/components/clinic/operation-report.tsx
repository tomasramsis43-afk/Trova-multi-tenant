'use client';

import { useState } from 'react';
import { formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { toIso } from '../maintenance/format';
import { grid } from '../purchases/common';
import { Field } from '../ui';
import type { OperationFile } from './data';

export const REPORT_FIELDS = [
  ['report', 'تقرير العملية', 4000],
  ['findings', 'الموجودات أثناء العملية', 4000],
  ['complications', 'المضاعفات', 2000],
  ['specimens', 'العينات المرسلة', 2000],
  ['postop', 'تعليمات ما بعد العملية', 4000],
] as const;

type Key = (typeof REPORT_FIELDS)[number][0];

/** The surgeon's report, and a correction of the actual times. */
export function OperationReportForm({
  operation: o,
  busy,
  onSave,
}: {
  operation: OperationFile;
  busy: boolean;
  onSave: (body: object) => Promise<boolean>;
}) {
  const [text, setText] = useState<Record<Key, string>>(
    () => Object.fromEntries(REPORT_FIELDS.map(([k]) => [k, o[k] ?? ''])) as Record<Key, string>,
  );
  const [blood, setBlood] = useState(o.bloodLossMl === null ? '' : String(o.bloodLossMl));
  const [started, setStarted] = useState('');
  const [ended, setEnded] = useState('');
  const bad = blood !== '' && (!/^\d{1,6}$/.test(blood) || Number(blood) > 100_000);
  const save = () =>
    onSave({
      ...Object.fromEntries(REPORT_FIELDS.map(([k]) => [k, text[k].trim() || null])),
      bloodLossMl: blood === '' ? null : Number(blood),
      ...(started ? { startedAt: toIso(started) } : {}),
      ...(ended ? { endedAt: toIso(ended) } : {}),
    }).then((ok) => {
      if (!ok) return;
      setStarted('');
      setEnded('');
    });
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {o.reportAt ? (
        <p className="t-muted">
          {tr('آخر تعديل')}: <bdi>{o.reportBy}</bdi> · <bdi>{formatDateTime(o.reportAt)}</bdi>
        </p>
      ) : null}
      {REPORT_FIELDS.map(([k, label, max]) => (
        <div className="t-field" key={k}>
          <label className="t-label" htmlFor={`r-${k}`}>
            {tr(label)}
          </label>
          <textarea
            id={`r-${k}`}
            className="t-input"
            rows={k === 'report' ? 5 : 2}
            maxLength={max}
            value={text[k]}
            onChange={(e) => setText((t) => ({ ...t, [k]: e.target.value }))}
          />
        </div>
      ))}
      <div style={grid}>
        <Field
          label={tr('الدم المفقود (مل)')}
          inputMode="numeric"
          dir="ltr"
          value={blood}
          error={bad ? tr('اكتب رقمًا صحيحًا') : null}
          onChange={(e) => setBlood(latin(e.target.value))}
        />
        {o.startedAt ? (
          <Field
            label={tr('تصحيح وقت البدء')}
            type="datetime-local"
            value={started}
            onChange={(e) => setStarted(e.target.value)}
          />
        ) : null}
        {o.status === 'done' && o.endedAt ? (
          <Field
            label={tr('تصحيح وقت الانتهاء')}
            type="datetime-local"
            value={ended}
            onChange={(e) => setEnded(e.target.value)}
          />
        ) : null}
      </div>
      <button
        type="button"
        className="t-btn t-btn-primary"
        style={{ justifySelf: 'start' }}
        disabled={busy || bad}
        onClick={() => void save()}
      >
        {tr('حفظ التقرير')}
      </button>
    </div>
  );
}
