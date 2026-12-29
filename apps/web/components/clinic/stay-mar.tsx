'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate, formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { DOSE_STATUS, MED_ROUTE } from '../../lib/labels';
import { today } from '../../lib/ledger';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Pending, useLoad } from '../purchases/common';
import { Dialog } from '../ui';
import { clocks, CLN, type Dose, type Mar, type MedOrder } from './data';
import { DoseDialog, type DoseTarget } from './dose-dialog';
import { MarPaper, type MarPatient } from './mar-paper';
import { ReasonDialog, Time } from './stay-common';

const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** "Every 8 hours", "daily at 08:00 · 20:00": how often an order falls due. */
export function ScheduleText({ order: o }: { order: MedOrder }) {
  if (o.kind === 'once') return <>{tr('جرعة واحدة')}</>;
  if (o.kind === 'interval') return <>{tr('كل {n} ساعة', { n: o.everyHours! })}</>;
  if (o.kind === 'times') {
    return (
      <>
        {tr('يوميًا')} {clocks(o.times)}
      </>
    );
  }
  return (
    <>
      {tr('عند اللزوم')}: {o.reason}
      {o.everyHours ? <> · {tr('أقل مدة بين جرعتين: {n} ساعة', { n: o.everyHours })}</> : null}
      {o.maxPerDay ? <> · {tr('الأقصى في اليوم: {n}', { n: o.maxPerDay })}</> : null}
    </>
  );
}

function DoseLine({ dose, onVoid }: { dose: Dose; onVoid: (() => void) | null }) {
  const struck = dose.voided ? { textDecoration: 'line-through' } : undefined;
  return (
    <span className="t-row" style={{ flexWrap: 'wrap' }}>
      <span
        className={`t-badge ${dose.voided ? '' : DOSE_STATUS[dose.status].tone}`}
        style={struck}
      >
        {tr(DOSE_STATUS[dose.status].text)}
      </span>
      <span className="t-muted" style={struck}>
        <bdi>{formatDateTime(dose.at)}</bdi> · {dose.by}
        {dose.dose ? <> · {dose.dose}</> : null}
        {dose.note ? <> · {dose.note}</> : null}
      </span>
      {dose.voided ? (
        <span className="t-muted">
          {tr('مُبطلة')}: {dose.voided.reason} · {dose.voided.by}
        </span>
      ) : onVoid ? (
        <button type="button" className="t-linkbtn" onClick={onVoid}>
          {tr('إبطال')}
        </button>
      ) : null}
    </span>
  );
}

/** One day of the administration record: every due dose, tapped to record it. */
export function MarPanel({
  id,
  patient,
  canRecord,
  onChanged,
}: {
  id: string;
  patient: MarPatient;
  canRecord: boolean;
  onChanged: () => void;
}) {
  const [date, setDate] = useState(today);
  const mar = useLoad(
    () => api<Mar>(`${CLN}/admissions/${id}/mar?date=${date}`),
    date,
    CLINIC_ERRORS,
  );
  const [target, setTarget] = useState<DoseTarget | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const done = () => {
    setTarget(null);
    setVoiding(null);
    mar.reload();
    onChanged();
  };
  const data = mar.data?.date === date ? mar.data : null;
  const give = (o: MedOrder, dueAt?: string) =>
    setTarget({
      orderId: o.id,
      drug: o.drug,
      dose: o.dose,
      route: o.route,
      allergies: patient.allergies,
      ...(dueAt ? { dueAt } : {}),
    });
  const voidOf = (dose: Dose) => (canRecord ? () => setVoiding(dose.id) : null);
  return (
    <section className="t-panel" aria-labelledby="h-mar">
      <div className="t-panel-h">
        <h2 id="h-mar">{tr('سجل إعطاء الأدوية')}</h2>
        <button
          type="button"
          className="t-btn t-btn-ghost t-push"
          disabled={!data?.orders.length}
          onClick={() => setPrinting(true)}
        >
          {tr('طباعة سجل اليوم')}
        </button>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        <div className="t-row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => setDate(shift(date, -1))}
          >
            {tr('اليوم السابق')}
          </button>
          <b>
            <bdi>{formatDate(date)}</bdi>
          </b>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => setDate(shift(date, 1))}
          >
            {tr('اليوم التالي')}
          </button>
        </div>
        {!data ? (
          <Pending error={mar.error} retry={mar.reload} />
        ) : data.orders.length ? (
          data.orders.map((o) => (
            <div key={o.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <p style={{ margin: 0 }}>
                <b>{o.drug}</b> · <bdi>{o.dose}</bdi> · {tr(MED_ROUTE[o.route])}
                {o.stoppedAt ? <span className="t-badge is-bad">{tr('موقوف')}</span> : null}
              </p>
              <p className="t-muted" style={{ marginTop: 4 }}>
                <ScheduleText order={o} />
              </p>
              <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
                {o.slots.map((s) => (
                  <li key={s.dueAt} style={{ display: 'grid', gap: 4 }}>
                    <span className="t-row" style={{ flexWrap: 'wrap' }}>
                      <b>
                        <Time minute={s.minute} />
                      </b>
                      {s.dose ? (
                        <DoseLine dose={s.dose} onVoid={voidOf(s.dose)} />
                      ) : (
                        <>
                          <span className={`t-badge ${s.late ? 'is-bad' : ''}`}>
                            {s.late ? tr('متأخرة') : tr('لم تُسجَّل')}
                          </span>
                          {canRecord ? (
                            <button
                              type="button"
                              className="t-btn t-btn-secondary t-btn-sm"
                              onClick={() => give(o, s.dueAt)}
                            >
                              {tr('تسجيل')}
                            </button>
                          ) : null}
                        </>
                      )}
                    </span>
                    {s.voided.map((d) => (
                      <DoseLine key={d.id} dose={d} onVoid={null} />
                    ))}
                  </li>
                ))}
                {o.prn.map((d) => (
                  <li key={d.id} className="t-row" style={{ flexWrap: 'wrap' }}>
                    <b>
                      <Time minute={d.minute} />
                    </b>
                    <DoseLine dose={d} onVoid={voidOf(d)} />
                  </li>
                ))}
              </ul>
              {o.running && canRecord ? (
                <button type="button" className="t-btn t-btn-secondary" onClick={() => give(o)}>
                  {tr('إعطاء جرعة')}
                </button>
              ) : null}
            </div>
          ))
        ) : (
          <p className="t-muted">{tr('لا توجد جرعات في هذا اليوم')}</p>
        )}
      </div>
      {target ? (
        <DoseDialog target={target} onClose={() => setTarget(null)} onSaved={done} />
      ) : null}
      {voiding ? (
        <ReasonDialog
          title={tr('إبطال تسجيل الجرعة')}
          label={tr('سبب الإبطال')}
          path={`med-doses/${voiding}/void`}
          onClose={() => setVoiding(null)}
          onSaved={done}
        />
      ) : null}
      {printing && data ? (
        <Dialog
          title={tr('طباعة سجل اليوم')}
          onClose={() => setPrinting(false)}
          footer={
            <>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setPrinting(false)}
              >
                {tr('إغلاق')}
              </button>
              <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
                {tr('طباعة')}
              </button>
            </>
          }
        >
          <p>
            {patient.name} · <bdi>{formatDate(date)}</bdi>
          </p>
          <MarPaper mar={data} patient={patient} />
        </Dialog>
      ) : null}
    </section>
  );
}
