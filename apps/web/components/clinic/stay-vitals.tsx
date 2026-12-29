'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { NEWS_RISK } from '../../lib/labels';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { DialogButtons, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, type Consciousness, type News, type Vital } from './data';
import { CONSCIOUSNESS } from './emergency-board';
import { VITALS, vitalOk } from './emergency-fields';
import { ReasonDialog, useSend } from './stay-common';

/** The score in words and number, or why there is none. */
export function NewsBadge({ news }: { news: News }) {
  if (news.score === null) {
    return (
      <span className="t-muted">
        {news.reason === 'child'
          ? tr('لا يُحسب لمن دون 16 عامًا')
          : news.reason === 'age_unknown'
            ? tr('لا يُحسب دون تاريخ الميلاد')
            : tr('القياسات غير مكتملة')}
      </span>
    );
  }
  return (
    <span className={`t-badge ${NEWS_RISK[news.risk].tone}`}>
      <bdi>{news.score}</bdi> · {tr(NEWS_RISK[news.risk].text)}
    </span>
  );
}

const pressure = (v: Vital) =>
  v.bpSystolic === null && v.bpDiastolic === null ? (
    '—'
  ) : (
    <bdi dir="ltr">
      {v.bpSystolic ?? '—'}/{v.bpDiastolic ?? '—'}
    </bdi>
  );
const value = (n: number | null) => (n === null ? '—' : <bdi dir="ltr">{n}</bdi>);

type Series = { name: string; values: (number | null)[]; dashed?: boolean };

/** One measure over time, oldest on the left: a line per series with its range written out. */
function Trend({ title, times, series }: { title: string; times: number[]; series: Series[] }) {
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  if (all.length < 2) return null;
  const min = Math.min(...all);
  const max = Math.max(...all);
  const from = times[0]!;
  const span = times.at(-1)! - from || 1;
  const x = (i: number) => 6 + ((times[i]! - from) / span) * 228;
  const y = (v: number) => (max === min ? 35 : 62 - ((v - min) / (max - min)) * 54);
  return (
    <figure style={{ margin: 0 }}>
      <figcaption>
        <b>{title}</b>{' '}
        <bdi dir="ltr" className="t-muted">
          {min} – {max}
        </bdi>
      </figcaption>
      <svg viewBox="0 0 240 70" width="100%" role="img" aria-label={title} direction="ltr">
        {series.map((s) => {
          const points = s.values.flatMap((v, i) => (v === null ? [] : [[x(i), y(v)] as const]));
          return (
            <g key={s.name} fill="var(--accent-fill)" stroke="var(--accent-fill)">
              <polyline
                points={points.map((p) => p.join(',')).join(' ')}
                fill="none"
                strokeWidth="2"
                strokeDasharray={s.dashed ? '4 3' : undefined}
              />
              {points.map(([cx, cy], i) => (
                <circle key={i} cx={cx} cy={cy} r="2.5" />
              ))}
            </g>
          );
        })}
      </svg>
      {series.length > 1 ? (
        <span className="t-muted">
          {tr('{solid}: خط متصل، {dashed}: خط متقطع', {
            solid: series[0]!.name,
            dashed: series[1]!.name,
          })}
        </span>
      ) : null}
    </figure>
  );
}

function Trends({ rows }: { rows: Vital[] }) {
  const used = rows.filter((v) => !v.voided).reverse();
  const times = used.map((v) => Date.parse(v.takenAt));
  const of = (key: 'pulse' | 'temperature' | 'bpSystolic' | 'bpDiastolic' | 'oxygen') =>
    used.map((v) => v[key]);
  return (
    <div style={{ ...grid, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
      <Trend
        title={tr('النبض')}
        times={times}
        series={[{ name: tr('النبض'), values: of('pulse') }]}
      />
      <Trend
        title={tr('الحرارة')}
        times={times}
        series={[{ name: tr('الحرارة'), values: of('temperature') }]}
      />
      <Trend
        title={tr('ضغط الدم')}
        times={times}
        series={[
          { name: tr('الانقباضي'), values: of('bpSystolic') },
          { name: tr('الانبساطي'), values: of('bpDiastolic'), dashed: true },
        ]}
      />
      <Trend
        title={tr('الأكسجين %')}
        times={times}
        series={[{ name: tr('الأكسجين %'), values: of('oxygen') }]}
      />
    </div>
  );
}

export function VitalsPanel({
  id,
  canRecord,
  onChanged,
}: {
  id: string;
  canRecord: boolean;
  onChanged: () => void;
}) {
  const list = useLoad(() => api<Vital[]>(`${CLN}/admissions/${id}/vitals`), id, CLINIC_ERRORS);
  const [recording, setRecording] = useState(false);
  const [voiding, setVoiding] = useState<string | null>(null);
  const done = () => {
    setRecording(false);
    setVoiding(null);
    list.reload();
    onChanged();
  };
  const rows = list.data;
  return (
    <section className="t-panel" aria-labelledby="h-vitals">
      <div className="t-panel-h">
        <h2 id="h-vitals">{tr('العلامات الحيوية')}</h2>
        {canRecord ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            onClick={() => setRecording(true)}
          >
            {tr('تسجيل قراءة')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        {!rows ? (
          <Pending error={list.error} retry={list.reload} />
        ) : rows.length ? (
          <>
            <Trends rows={rows} />
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الوقت')}</th>
                    <th>{tr('الضغط')}</th>
                    <th>{tr('النبض')}</th>
                    <th>{tr('الحرارة')}</th>
                    <th>{tr('الأكسجين %')}</th>
                    <th>{tr('التنفس')}</th>
                    <th>{tr('الوعي')}</th>
                    <th>{tr('الألم')}</th>
                    <th>{tr('سكر الدم')}</th>
                    <th>{tr('مؤشر الإنذار المبكر (NEWS2)')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((v) => {
                    const struck = v.voided ? { textDecoration: 'line-through' } : undefined;
                    const cell = (label: string, content: React.ReactNode) => (
                      <td data-label={label} style={struck}>
                        {content}
                      </td>
                    );
                    return (
                      <tr key={v.id}>
                        <td data-label={tr('الوقت')} className="c-title">
                          <bdi style={struck}>{formatDateTime(v.takenAt)}</bdi>{' '}
                          <span className="t-muted">{v.by}</span>
                          {v.note ? <div className="t-muted">{v.note}</div> : null}
                          {v.voided ? (
                            <div>
                              <span className="t-badge is-bad">{tr('مُبطلة')}</span>{' '}
                              <span className="t-muted">
                                {v.voided.reason} · {v.voided.by}
                              </span>
                            </div>
                          ) : null}
                        </td>
                        {cell(tr('الضغط'), pressure(v))}
                        {cell(tr('النبض'), value(v.pulse))}
                        {cell(tr('الحرارة'), value(v.temperature))}
                        {cell(
                          tr('الأكسجين %'),
                          <>
                            {value(v.oxygen)}
                            {v.onOxygen ? (
                              <span className="t-muted"> {tr('على الأكسجين')}</span>
                            ) : null}
                          </>,
                        )}
                        {cell(tr('التنفس'), value(v.respiration))}
                        {cell(
                          tr('الوعي'),
                          v.consciousness ? tr(CONSCIOUSNESS[v.consciousness]) : '—',
                        )}
                        {cell(tr('الألم'), value(v.pain))}
                        {cell(tr('سكر الدم'), value(v.glucose))}
                        {cell(
                          tr('مؤشر الإنذار المبكر (NEWS2)'),
                          v.voided ? '—' : <NewsBadge news={v.news2} />,
                        )}
                        <td>
                          {!v.voided && canRecord ? (
                            <button
                              type="button"
                              className="t-linkbtn"
                              onClick={() => setVoiding(v.id)}
                            >
                              {tr('إبطال')}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="t-muted">{tr('لم تُسجَّل علامات حيوية')}</p>
        )}
        <p className="t-muted">
          {tr(
            'مؤشر الإنذار المبكر (NEWS2) يساند التقدير السريري ولا يحل محله، ولا يُستخدم للحوامل.',
          )}
        </p>
      </div>
      {recording ? (
        <VitalsDialog id={id} onClose={() => setRecording(false)} onSaved={done} />
      ) : null}
      {voiding ? (
        <ReasonDialog
          title={tr('إبطال القراءة')}
          label={tr('سبب الإبطال')}
          path={`vitals/${voiding}/void`}
          onClose={() => setVoiding(null)}
          onSaved={done}
        />
      ) : null}
    </section>
  );
}

const glucoseOk = (v: string) => v === '' || (/^\d{1,4}(\.\d)?$/.test(v) && Number(v) <= 2000);

function VitalsDialog({
  id,
  onClose,
  onSaved,
}: {
  id: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [consciousness, setConsciousness] = useState<'' | Consciousness>('');
  const [onOxygen, setOnOxygen] = useState(false);
  const [glucose, setGlucose] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useSend();
  const ok =
    VITALS.every(([k, , min, max]) => vitalOk(k, min, max, values[k] ?? '')) && glucoseOk(glucose);
  const some = VITALS.some(([k]) => values[k]) || consciousness !== '' || glucose !== '';

  const submit = () =>
    void run(`admissions/${id}/vitals`, {
      ...Object.fromEntries(VITALS.filter(([k]) => values[k]).map(([k]) => [k, Number(values[k])])),
      ...(consciousness ? { consciousness } : {}),
      onOxygen,
      ...(glucose ? { glucose: Number(glucose) } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    }).then((done) => done && onSaved());

  return (
    <Dialog
      wide
      title={tr('تسجيل علامات حيوية')}
      onClose={onClose}
      footer={<DialogButtons onClose={onClose} disabled={busy || !ok || !some} onSave={submit} />}
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        {VITALS.map(([k, label, min, max]) => (
          <Field
            key={k}
            label={tr(label)}
            inputMode="decimal"
            dir="ltr"
            error={vitalOk(k, min, max, values[k] ?? '') ? null : tr('قيمة خارج الحدود المقبولة')}
            value={values[k] ?? ''}
            onChange={(e) => setValues({ ...values, [k]: latin(e.target.value) })}
          />
        ))}
        <SelectField
          label={tr('مستوى الوعي')}
          value={consciousness}
          onChange={(e) => setConsciousness(e.target.value as '' | Consciousness)}
        >
          <option value="">{tr('لم يُقيَّم')}</option>
          {Object.entries(CONSCIOUSNESS).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('سكر الدم (مجم/دل)')}
          inputMode="decimal"
          dir="ltr"
          error={glucoseOk(glucose) ? null : tr('قيمة خارج الحدود المقبولة')}
          value={glucose}
          onChange={(e) => setGlucose(latin(e.target.value))}
        />
      </div>
      <label className="t-check">
        <input type="checkbox" checked={onOxygen} onChange={(e) => setOnOxygen(e.target.checked)} />
        {tr('المريض على الأكسجين')}
      </label>
      <Field
        label={tr('ملاحظة (اختياري)')}
        maxLength={1000}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </Dialog>
  );
}
