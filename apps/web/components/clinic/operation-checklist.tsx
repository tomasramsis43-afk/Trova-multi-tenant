'use client';

import { useState } from 'react';
import { formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { Alert, Field } from '../ui';
import type { OperationFile, Stage } from './data';
import { CHECK_ITEM, consentList, STAGE } from './operation-labels';

type Answers = Record<string, 'done' | 'na'>;

/** One stage of the surgical safety checklist: who signed it, and the form to sign it. */
export function ChecklistStage({
  operation,
  stage,
  open,
  blocked,
  busy,
  onSign,
}: {
  operation: OperationFile;
  stage: Stage;
  /** The stage can be signed now, by this user. */
  open: boolean;
  /** Why not yet, when the user could otherwise sign. */
  blocked: string | null;
  busy: boolean;
  onSign: (answers: Answers, note: string) => Promise<boolean>;
}) {
  const [answers, setAnswers] = useState<Answers>({});
  const [note, setNote] = useState('');
  const [again, setAgain] = useState(false);
  const signed = operation.checks.filter((c) => c.stage === stage);
  const standing = signed.some((c) => c.current);
  const items = operation.checklist[stage];
  const form = open && !blocked && (!standing || again);
  const complete = items.every((i) => answers[i.key]);
  return (
    <section aria-labelledby={`h-${stage}`} style={{ display: 'grid', gap: 8 }}>
      <h3 id={`h-${stage}`} style={{ margin: 0, fontSize: 16 }}>
        {tr(STAGE[stage])}{' '}
        {standing ? (
          <span className="t-badge is-ok">{tr('موقّعة')}</span>
        ) : (
          <span className="t-badge">{tr('لم تُوقَّع')}</span>
        )}
      </h3>
      {signed.map((c) => (
        <div key={c.id} className={c.current ? undefined : 't-muted'}>
          {tr('وقّعها')} <bdi>{c.by}</bdi> · <bdi>{formatDateTime(c.at)}</bdi>
          {c.current ? '' : ` · ${tr('توقيع سابق لا يُعتد به')}`}
          {Object.entries(c.answers)
            .filter(([, v]) => v === 'na')
            .map(([k]) => (
              <div key={k}>
                {tr(CHECK_ITEM[k] ?? k)}: {tr('لا ينطبق')}
              </div>
            ))}
          {c.note ? <div style={{ whiteSpace: 'pre-wrap' }}>{c.note}</div> : null}
        </div>
      ))}
      {open && blocked && !standing ? <Alert tone="info" title={blocked} /> : null}
      {open && !blocked && standing && !again ? (
        <button
          type="button"
          className="t-linkbtn"
          style={{ justifySelf: 'start' }}
          onClick={() => setAgain(true)}
        >
          {tr('إعادة التوقيع')}
        </button>
      ) : null}
      {form ? (
        <>
          {items.map((item) => (
            <fieldset
              key={item.key}
              className="t-row"
              style={{
                border: 0,
                padding: 0,
                margin: 0,
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <legend style={{ float: 'inline-start' }}>
                {tr(CHECK_ITEM[item.key] ?? item.key)}
                {/* The recorded state beside it; the answer stays the person's own check. */}
                {item.key === 'consent' && operation.consent ? (
                  <span
                    className={`t-badge ${operation.consent.missing.length ? 'is-warn' : 'is-ok'}`}
                  >
                    {operation.consent.missing.length
                      ? tr('غير مسجّل: {list}', { list: consentList(operation.consent.missing) })
                      : tr('الإقرار الموقّع مسجّل')}
                  </span>
                ) : null}
              </legend>
              <div className="t-seg">
                {(item.na ? (['done', 'na'] as const) : (['done'] as const)).map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={answers[item.key] === v}
                    onClick={() => setAnswers((a) => ({ ...a, [item.key]: v }))}
                  >
                    {v === 'done' ? tr('تم') : tr('لا ينطبق')}
                  </button>
                ))}
              </div>
            </fieldset>
          ))}
          <Field
            label={tr('ملاحظة (اختياري)')}
            maxLength={1000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="button"
            className="t-btn t-btn-primary"
            style={{ justifySelf: 'start' }}
            disabled={busy || !complete}
            onClick={() =>
              void onSign(answers, note.trim()).then((ok) => {
                if (!ok) return;
                setAnswers({});
                setNote('');
                setAgain(false);
              })
            }
          >
            {tr('توقيع المرحلة')}
          </button>
        </>
      ) : null}
    </section>
  );
}
