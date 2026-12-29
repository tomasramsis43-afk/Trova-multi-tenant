'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  CLN,
  clock,
  minutesOf,
  useClinicAccess,
  useDoctors,
  type Procedure,
  type Stay,
} from '../../../../../components/clinic/data';
import { GiveSupply } from '../../../../../components/clinic/give-supply';
import { ReportDialog } from '../../../../../components/clinic/report-dialog';
import { ServicesPanel } from '../../../../../components/clinic/services-panel';
import { MarPanel } from '../../../../../components/clinic/stay-mar';
import { MedOrdersPanel } from '../../../../../components/clinic/stay-meds';
import { VitalsPanel } from '../../../../../components/clinic/stay-vitals';
import { VisitOrders } from '../../../../../components/clinic/visit-orders';
import { WatchBadges } from '../../../../../components/clinic/watch-badges';
import { latin } from '../../../../../components/inventory/common';
import { errorText, grid, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert, Field, SelectField } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatAmount, formatDate } from '../../../../../lib/format';
import { today } from '../../../../../lib/ledger';
import { CLINIC_ERRORS } from '../../../../../lib/messages/clinic';
import { isEn, tr } from '../../../../../lib/i18n';

const TABS = {
  vitals: 'العلامات الحيوية',
  meds: 'الأدوية',
  tests: 'التحاليل والخدمات',
  follow: 'المتابعة',
} as const;

/**
 * One stay as the doctor and the nurse read it: vital signs, medication, tests and services,
 * operations, supplies and notes.
 */
export default function StayPage() {
  const { id } = useParams<{ id: string }>();
  const { may, writable } = useClinicAccess();
  const stay = useLoad(() => api<Stay>(`${CLN}/admissions/${id}`), id, CLINIC_ERRORS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<keyof typeof TABS>('vitals');
  const [report, setReport] = useState<string | null>(null);
  // A change to orders or doses is read again by the lists beside it.
  const [meds, setMeds] = useState(0);

  async function send(path: string, body: object): Promise<boolean> {
    setBusy(true);
    setError(null);
    let ok = true;
    try {
      await api(`${CLN}/${path}`, { method: 'POST', body });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      ok = false;
    }
    stay.reload();
    setBusy(false);
    return ok;
  }

  const a = stay.data;
  if (!a) return <Pending error={stay.error} retry={stay.reload} />;
  const admitted = a.status === 'admitted' && writable;
  const open = admitted && may('records.write');
  const nursing = admitted && may('nursing.write');
  // Records of the last day may still be completed after a discharge.
  const records = writable && (may('records.write') || may('nursing.write'));
  const changed = () => stay.reload();
  const medsChanged = () => {
    setMeds((n) => n + 1);
    stay.reload();
  };
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{a.patient.name}</h1>
          <p className="t-muted">
            {a.patient.fileNo} · {a.doctor} · {a.bed.name} · {formatDate(a.admittedDay)}
            {a.dischargedDay ? ` - ${formatDate(a.dischargedDay)}` : ''}
          </p>
          {a.status === 'admitted' ? <WatchBadges watch={a.watch} /> : null}
        </div>
        <Link className="t-btn t-btn-ghost" href="/clinic/inpatient">
          {tr('رجوع')}
        </Link>
      </div>
      {a.patient.allergies ? (
        <Alert tone="bad" title={`${tr('الحساسية')}: ${a.patient.allergies}`} />
      ) : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      {a.reason || a.summary ? (
        <section className="t-panel">
          <div className="t-panel-b" style={{ whiteSpace: 'pre-wrap' }}>
            {a.reason ? (
              <p>
                <b>{tr('سبب الإدخال')}:</b> {a.reason}
              </p>
            ) : null}
            {a.summary ? (
              <p>
                <b>{tr('ملخص الخروج')}:</b> {a.summary}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      <div
        className="t-seg"
        role="group"
        aria-label={tr('أقسام الملف')}
        style={{ marginBlock: 12 }}
      >
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map((k) => (
          <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}>
            {tr(TABS[k])}
          </button>
        ))}
      </div>

      {tab === 'vitals' ? (
        <VitalsPanel id={id} canRecord={records && a.status !== 'cancelled'} onChanged={changed} />
      ) : null}

      {tab === 'meds' ? (
        <div style={{ display: 'grid', gap: 16 }}>
          <MedOrdersPanel
            key={`orders-${meds}`}
            id={id}
            allergies={a.patient.allergies}
            canOrder={open}
            canSupply={nursing}
            onChanged={medsChanged}
          />
          <MarPanel
            key={`mar-${meds}`}
            id={id}
            patient={{
              name: a.patient.name,
              fileNo: a.patient.fileNo,
              bed: a.bed.name,
              allergies: a.patient.allergies,
            }}
            canRecord={records && a.status !== 'cancelled'}
            onChanged={changed}
          />
        </div>
      ) : null}

      {tab === 'tests' ? (
        <div style={{ display: 'grid', gap: 16 }}>
          <VisitOrders base={`admissions/${id}`} canWrite={open} onPrint={setReport} />
          <ServicesPanel base={`admissions/${id}`} open={admitted} />
          {report ? <ReportDialog orderId={report} onClose={() => setReport(null)} /> : null}
        </div>
      ) : null}

      {tab !== 'follow' ? null : (
        <div style={{ display: 'grid', gap: 16 }}>
          <section className="t-panel" aria-labelledby="h-ops">
            <div className="t-panel-h">
              <h2 id="h-ops">{tr('العمليات الجراحية')}</h2>
            </div>
            <div className="t-panel-b">
              {a.operations.length ? (
                <ul>
                  {a.operations.map((o) => (
                    <Operation key={o.id} o={o} open={open} busy={busy} send={send} />
                  ))}
                </ul>
              ) : (
                <p className="t-muted">{tr('لا توجد عمليات جراحية')}</p>
              )}
              {open ? <Schedule id={id} from={a.admittedDay} busy={busy} send={send} /> : null}
            </div>
          </section>

          <section className="t-panel" aria-labelledby="h-supplies">
            <div className="t-panel-h">
              <h2 id="h-supplies">{tr('الأدوية والمستلزمات')}</h2>
            </div>
            <div className="t-panel-b">
              {a.supplies.length ? (
                <ul>
                  {a.supplies.map((s) => (
                    <li key={s.id}>
                      <b>{s.name}</b>{' '}
                      <span className="t-muted">
                        × {s.qty} · {formatAmount(s.amount, 2)}
                      </span>{' '}
                      {nursing ? (
                        <button
                          type="button"
                          className="t-linkbtn"
                          disabled={busy}
                          onClick={() => void send(`supplies/${s.id}/return`, {})}
                        >
                          {tr('إرجاع إلى المستودع')}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="t-muted">{tr('لم يُصرف شيء')}</p>
              )}
              {nursing ? <GiveSupply id={id} busy={busy} send={send} /> : null}
            </div>
          </section>

          <section className="t-panel" aria-labelledby="h-notes">
            <div className="t-panel-h">
              <h2 id="h-notes">{tr('ملاحظات المتابعة')}</h2>
            </div>
            <div className="t-panel-b">
              {open || nursing ? <NoteForm id={id} busy={busy} send={send} /> : null}
              {a.notes.length ? (
                <ul>
                  {a.notes.map((n) => (
                    <li key={n.id}>
                      <div style={{ whiteSpace: 'pre-wrap' }}>{n.text}</div>
                      <span className="t-muted">
                        {new Date(n.at).toLocaleString(isEn() ? 'en' : 'ar-EG-u-nu-latn')} · {n.by}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="t-muted">{tr('لا توجد ملاحظات')}</p>
              )}
            </div>
          </section>
        </div>
      )}
    </>
  );
}

type Send = (path: string, body: object) => Promise<boolean>;

function Operation({
  o,
  open,
  busy,
  send,
}: {
  o: Stay['operations'][number];
  open: boolean;
  busy: boolean;
  send: Send;
}) {
  const [report, setReport] = useState('');
  return (
    <li>
      <b>{o.name}</b>{' '}
      <span className="t-muted">
        {o.surgeon} · {formatDate(o.date)}
        {o.startMinute === null ? '' : ` · ${clock(o.startMinute)}`}
      </span>
      {o.status === 'done' ? (
        <>
          {' '}
          <span className="t-badge is-ok">{tr('تمت')}</span>
          {o.report ? <div style={{ whiteSpace: 'pre-wrap' }}>{o.report}</div> : null}
        </>
      ) : open ? (
        <div className="t-row" style={{ alignItems: 'end', flexWrap: 'wrap' }}>
          <Field
            label={tr('تقرير العملية (اختياري)')}
            maxLength={4000}
            value={report}
            onChange={(e) => setReport(e.target.value)}
          />
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy}
            onClick={() =>
              void send(`operations/${o.id}/done`, report.trim() ? { report: report.trim() } : {})
            }
          >
            {tr('تمت العملية')}
          </button>
          <button
            type="button"
            className="t-linkbtn"
            disabled={busy}
            onClick={() => void send(`operations/${o.id}/cancel`, {})}
          >
            {tr('إلغاء العملية')}
          </button>
        </div>
      ) : null}
    </li>
  );
}

function Schedule({
  id,
  from,
  busy,
  send,
}: {
  id: string;
  from: string;
  busy: boolean;
  send: Send;
}) {
  const list = useLoad(() => api<Procedure[]>(`${CLN}/procedures`), '', CLINIC_ERRORS);
  const doctors = useDoctors();
  const [procedure, setProcedure] = useState('');
  const [surgeon, setSurgeon] = useState('');
  const [date, setDate] = useState(today() > from ? today() : from);
  const [time, setTime] = useState('');
  const minute = minutesOf(time);
  const active = list.data?.filter((p) => p.isActive) ?? [];
  if (!active.length) return null;
  return (
    <>
      <div style={grid}>
        <SelectField
          label={tr('العملية')}
          value={procedure}
          onChange={(e) => setProcedure(e.target.value)}
        >
          <option value="">{tr('اختر')}</option>
          {active.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('الجرّاح')}
          value={surgeon}
          onChange={(e) => setSurgeon(e.target.value)}
        >
          <option value="">{tr('اختر الطبيب')}</option>
          {doctors.data
            ?.filter((d) => d.isActive)
            .map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
        </SelectField>
        <Field
          label={tr('اليوم')}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <Field
          label={tr('الساعة')}
          placeholder="10:30"
          dir="ltr"
          value={time}
          error={time && minute === null ? tr('اكتبها هكذا: 14:30') : null}
          onChange={(e) => setTime(latin(e.target.value))}
        />
      </div>
      <button
        type="button"
        className="t-btn t-btn-secondary"
        disabled={busy || !procedure || !surgeon || !date || (!!time && minute === null)}
        onClick={() =>
          void send(`admissions/${id}/operations`, {
            procedureId: procedure,
            surgeonId: surgeon,
            date,
            ...(minute === null ? {} : { startMinute: minute }),
          }).then((ok) => ok && setProcedure(''))
        }
      >
        {tr('جدولة عملية جراحية')}
      </button>
    </>
  );
}

function NoteForm({ id, busy, send }: { id: string; busy: boolean; send: Send }) {
  const [text, setText] = useState('');
  return (
    <div className="t-field">
      <label className="t-label" htmlFor="note">
        {tr('ملاحظة جديدة')}
      </label>
      <textarea
        id="note"
        className="t-input"
        rows={3}
        maxLength={4000}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button
        type="button"
        className="t-btn t-btn-secondary"
        disabled={busy || !text.trim()}
        onClick={() =>
          void send(`admissions/${id}/notes`, { text: text.trim() }).then((ok) => ok && setText(''))
        }
      >
        {tr('أضف')}
      </button>
    </div>
  );
}
