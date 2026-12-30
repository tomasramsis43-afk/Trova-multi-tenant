'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { CLN, type PatientRow } from './data';
import {
  CONFIRM_TEXT,
  MERGE_FIELDS,
  MERGE_TABLE_LABELS,
  mergeValue,
  REASONS,
  type Confirmable,
  type Duplicate,
  type MergeField,
  type MergePreview,
} from './merge-data';
import { tr } from '../../lib/i18n';

type Choices = Partial<Record<MergeField, 'kept' | 'merged'>>;

/** Picks the second file of this patient, compares the two and merges it into this one. */
export function MergeDialog({
  patient,
  onClose,
  onMerged,
}: {
  patient: { id: string; fileNo: string; name: string };
  onClose: () => void;
  onMerged: () => void;
}) {
  const [from, setFrom] = useState<string | null>(null);
  return from ? (
    <Compare
      kept={patient.id}
      from={from}
      onBack={() => setFrom(null)}
      onClose={onClose}
      onMerged={onMerged}
    />
  ) : (
    <Pick patient={patient} onClose={onClose} onPick={setFrom} />
  );
}

function Pick({
  patient,
  onClose,
  onPick,
}: {
  patient: { id: string; fileNo: string; name: string };
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const likely = useLoad(
    () => api<Duplicate[]>(`${CLN}/patients/${patient.id}/duplicates`),
    patient.id,
    CLINIC_ERRORS,
  );
  const found = useLoad(
    async () => {
      const text = q.trim();
      if (text.length < 2) return [];
      const res = await api<{ rows: PatientRow[] }>(
        `${CLN}/patients?limit=10&q=${encodeURIComponent(text)}`,
      );
      return res.rows.filter((r) => r.id !== patient.id);
    },
    q.trim(),
    CLINIC_ERRORS,
  );
  const row = (p: { id: string; fileNo: string; name: string }, more: string) => (
    <li key={p.id} style={{ marginBottom: 6 }}>
      <button type="button" className="t-btn t-btn-secondary" onClick={() => onPick(p.id)}>
        {p.name} · {p.fileNo}
      </button>{' '}
      <span className="t-muted">{more}</span>
    </li>
  );
  const list = { listStyle: 'none', margin: 0, padding: 0 } as const;
  return (
    <Dialog
      title={tr('دمج ملف مكرر')}
      onClose={onClose}
      wide
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إلغاء')}
        </button>
      }
    >
      <p style={{ margin: 0 }}>
        {tr('اختر الملف المكرر. سيبقى الملف {no} ويُنقل إليه كل ما في الملف الآخر.', {
          no: patient.fileNo,
        })}
      </p>
      {likely.error ? <Alert tone="bad" title={likely.error} /> : null}
      {likely.data?.length ? (
        <>
          <strong>{tr('ملفات يُحتمل أنها للمريض نفسه')}</strong>
          <ul style={list}>
            {likely.data.map((d) => row(d, d.reasons.map((r) => tr(REASONS[r])).join(tr('، '))))}
          </ul>
        </>
      ) : likely.data ? (
        <p className="t-muted">{tr('لم يُعثر على ملف مشابه. ابحث عنه.')}</p>
      ) : null}
      <Field
        label={tr('بحث بالاسم أو الجوال أو رقم الملف')}
        type="search"
        maxLength={100}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {found.error ? <Alert tone="bad" title={found.error} /> : null}
      <ul style={list}>{found.data?.map((p) => row(p, p.phone ?? ''))}</ul>
    </Dialog>
  );
}

function Compare({
  kept,
  from,
  onBack,
  onClose,
  onMerged,
}: {
  kept: string;
  from: string;
  onBack: () => void;
  onClose: () => void;
  onMerged: () => void;
}) {
  const preview = useLoad(
    () => api<MergePreview>(`${CLN}/patients/${kept}/merge-preview?from=${from}`),
    from,
    CLINIC_ERRORS,
  );
  const [choices, setChoices] = useState<Choices>({});
  const [confirmed, setConfirmed] = useState<Confirmable[]>([]);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = preview.data;

  // As the server decides it: the chosen written group against the one the bank confirmed.
  const written = p
    ? choices.bloodGroup === 'merged'
      ? p.merged.bloodGroup
      : (p.kept.bloodGroup ?? p.merged.bloodGroup)
    : null;
  const verified = p ? (p.kept.verifiedGroup ?? p.merged.verifiedGroup) : null;
  const needed: Confirmable[] = p
    ? [
        ...p.confirm,
        ...(verified && written && written !== verified ? (['bloodGroup'] as const) : []),
      ]
    : [];
  const ready = Boolean(
    p &&
    !p.blocks.length &&
    p.choose.every((f) => choices[f]) &&
    needed.every((c) => confirmed.includes(c)) &&
    reason.trim() &&
    typed.trim().toUpperCase() === p.kept.fileNo.toUpperCase(),
  );
  const unchosen = Boolean(p && !p.blocks.length && p.choose.some((f) => !choices[f]));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/patients/${kept}/merge`, {
        method: 'POST',
        body: {
          fromId: from,
          reason: reason.trim(),
          fileNo: typed.trim(),
          version: p!.version,
          choices,
          confirm: confirmed.filter((c) => needed.includes(c)),
        },
      });
      onMerged();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      // What was compared is no longer what is there: compare and choose again.
      if (err instanceof ApiError && err.code === 'MERGE_PREVIEW_OUTDATED') {
        setChoices({});
        setConfirmed([]);
        preview.reload();
      }
      setBusy(false);
    }
  }

  const fields = Object.keys(MERGE_FIELDS) as MergeField[];
  const moving = p ? Object.entries(p.merged.counts).filter(([, n]) => n > 0) : [];
  const medical: [string, string | null][] = p
    ? [
        [tr('الحساسية'), p.combined.allergies],
        [tr('أمراض مزمنة'), p.combined.chronic],
        [tr('ملاحظات طبية'), p.combined.medicalNotes],
      ]
    : [];
  const text = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;

  return (
    <Dialog
      title={tr('مقارنة الملفين')}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onBack}>
            {tr('ملف آخر')}
          </button>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-danger"
            disabled={!ready || busy}
            onClick={submit}
          >
            {tr('دمج الملفين')}
          </button>
        </>
      }
    >
      {!p ? (
        <Pending error={preview.error} retry={preview.reload} />
      ) : (
        <>
          <p style={{ margin: 0 }}>
            {tr('يبقى الملف {kept}، ويُدمج فيه الملف {merged}.', {
              kept: p.kept.fileNo,
              merged: p.merged.fileNo,
            })}
          </p>
          {p.blocks.map((b) => (
            <Alert
              key={b.code}
              tone="bad"
              title={tr(CLINIC_ERRORS[b.code] ?? 'لا يمكن الدمج الآن.')}
            >
              {b.detail ? <bdi>{b.detail}</bdi> : null}
            </Alert>
          ))}
          {p.warnings.includes('MERGE_SAME_DAY_BOOKING') ? (
            <Alert
              tone="warn"
              title={tr('في الملفين موعدان عند الطبيب نفسه في يوم واحد. راجعهما بعد الدمج.')}
            />
          ) : null}
          {p.warnings.includes('MERGE_INSURER_UNBILLED') ? (
            <Alert
              tone="warn"
              title={tr(
                'التأمين مختلف بين الملفين، وفي الملف المكرر خدمات لم تُفوتر أو موافقات تأمين مفتوحة. ما لم يُفوتر يُحسب بعد الدمج على تأمين الملف الباقي كما تختاره، فحصّله أو راجع الموافقات قبل الدمج.',
              )}
            />
          ) : null}
          {fields
            .filter((f) => mergeValue(p.kept, f, tr) || mergeValue(p.merged, f, tr))
            .map((f) =>
              p.choose.includes(f) ? (
                <fieldset key={f} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                  <legend className="t-label">{tr(MERGE_FIELDS[f])}</legend>
                  {(['kept', 'merged'] as const).map((side) => (
                    <label key={side} className="t-check">
                      <input
                        type="radio"
                        name={`merge-${f}`}
                        checked={choices[f] === side}
                        onChange={() => setChoices((c) => ({ ...c, [f]: side }))}
                      />
                      <span style={text}>
                        <bdi>{mergeValue(p[side], f, tr)}</bdi>{' '}
                        <span className="t-muted">({p[side].fileNo})</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              ) : (
                <div key={f} className="t-row">
                  <span className="t-muted">{tr(MERGE_FIELDS[f])}</span>
                  <bdi style={text}>{mergeValue(p.kept, f, tr) || mergeValue(p.merged, f, tr)}</bdi>
                </div>
              ),
            )}
          {verified ? (
            <div className="t-row">
              <span className="t-muted">{tr('فصيلة الدم المؤكدة')}</span>
              <bdi>{verified}</bdi>
            </div>
          ) : null}
          {medical.some(([, v]) => v) ? (
            <>
              <strong>{tr('يُجمع من الملفين دون حذف')}</strong>
              {medical
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k}>
                    <span className="t-muted">{k}</span>
                    <div style={text}>{v}</div>
                  </div>
                ))}
            </>
          ) : null}
          <strong>{tr('ما يُنقل من الملف المكرر')}</strong>
          {moving.length ? (
            <ul style={{ margin: 0 }}>
              {moving.map(([t, n]) => (
                <li key={t}>
                  {tr(MERGE_TABLE_LABELS[t] ?? t)}: {n}
                </li>
              ))}
            </ul>
          ) : (
            <p className="t-muted" style={{ margin: 0 }}>
              {tr('لا توجد سجلات في الملف المكرر.')}
            </p>
          )}
          {needed.map((c) => (
            <label key={c} className="t-check">
              <input
                type="checkbox"
                checked={confirmed.includes(c)}
                onChange={(e) =>
                  setConfirmed((all) =>
                    e.target.checked ? [...all, c] : all.filter((x) => x !== c),
                  )
                }
              />
              <span>{tr(CONFIRM_TEXT[c])}</span>
            </label>
          ))}
          {p.blocks.length ? null : (
            <>
              {unchosen ? (
                <p role="status">
                  {tr('اختر أعلاه القيمة التي تبقى في كل حقل مختلف بين الملفين.')}
                </p>
              ) : null}
              <Alert tone="warn" title={tr('لا يمكن التراجع عن الدمج.')}>
                {tr('الفواتير والقيود والمطالبات السابقة تبقى بمبالغها كما هي.')}
              </Alert>
              <Field
                label={tr('سبب الدمج')}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <Field
                label={tr('للتأكيد، اكتب رقم الملف الباقي {no}', { no: p.kept.fileNo })}
                dir="ltr"
                maxLength={20}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </>
          )}
          {error ? <Alert tone="bad" title={error} /> : null}
        </>
      )}
    </Dialog>
  );
}
