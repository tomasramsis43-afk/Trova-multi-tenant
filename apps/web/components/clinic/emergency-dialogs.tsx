'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate, formatDateTime } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { tr } from '../../lib/i18n';
import type { Branch } from '../assets/types';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  ageOf,
  CLN,
  GENDER,
  useClinicAccess,
  useDoctors,
  type Bed,
  type Emergency,
  type EmergencyFile,
  type Outcome,
  type PatientRow,
} from './data';
import { ARRIVAL, CASE_STATUS, isOpen, OUTCOME } from './emergency-board';
import {
  CaseFields,
  emptyCase,
  emptyTriage,
  PatientSearch,
  PHONE,
  triageBody,
  TriageFields,
  triageReady,
  type CaseValues,
} from './emergency-fields';
import { LevelBadge, Vitals } from './emergency-parts';
import { ServicesPanel } from './services-panel';
import { WristbandPaper } from './wristband-paper';

const ER = `${CLN}/emergencies`;

interface Saving {
  onClose: () => void;
  onSaved: () => void;
}

/** One request at a time, with its error kept for the dialog. */
function useSave(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(path: string, body: object, method: 'POST' | 'PATCH' = 'POST') {
    setBusy(true);
    setError(null);
    try {
      await api(path, { method, body });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }
  return { busy, save, alert: error ? <Alert tone="bad" title={error} /> : null };
}

const trimmed = (v: CaseValues) => ({
  arrival: v.arrival,
  companionName: v.companionName.trim() || null,
  companionPhone: v.companionPhone.trim() || null,
  complaint: v.complaint.trim() || null,
});
const companionOk = (v: CaseValues) =>
  !v.companionPhone.trim() || PHONE.test(v.companionPhone.trim());

type Who = 'known' | 'new' | 'unknown';
const MODES: Record<Who, string> = {
  known: 'مريض له ملف',
  new: 'مريض جديد',
  unknown: 'مجهول الهوية',
};

/** Receives a patient: with a file, new, or not yet identified. */
export function RegisterDialog({ onClose, onSaved }: Saving) {
  const { may } = useClinicAccess();
  const searches = may('patients.view');
  const triages = may('nursing.write') || may('records.write');
  const branches = useLoad(() => api<Branch[]>('/v1/branches').catch(() => [] as Branch[]));
  const [who, setWho] = useState<Who>(searches ? 'known' : 'new');
  const [chosen, setChosen] = useState<PatientRow | null>(null);
  const [person, setPerson] = useState({ name: '', gender: '', age: '', phone: '' });
  const [branch, setBranch] = useState('');
  const [value, setValue] = useState<CaseValues>(emptyCase);
  const [now, setNow] = useState(false);
  const [triage, setTriage] = useState(emptyTriage);
  const { busy, save, alert } = useSave(onSaved);
  const ageOk = !person.age || (/^\d{1,3}$/.test(person.age) && Number(person.age) <= 130);
  const phoneOk = !person.phone.trim() || PHONE.test(person.phone.trim());
  const ready =
    (who === 'known' ? Boolean(chosen) : ageOk && phoneOk) &&
    (who !== 'new' || Boolean(person.name.trim())) &&
    companionOk(value) &&
    (!now || triageReady(triage));

  const newPatient = () => ({
    ...(who === 'new' ? { name: person.name.trim() } : {}),
    ...(person.gender ? { gender: person.gender } : {}),
    ...(person.age ? { ageYears: Number(person.age) } : {}),
    ...(who === 'new' && person.phone.trim() ? { phone: person.phone.trim() } : {}),
  });

  const submit = () =>
    save(ER, {
      ...(who === 'known' ? { patientId: chosen!.id } : { newPatient: newPatient() }),
      ...trimmed(value),
      ...(branch ? { branchId: branch } : {}),
      ...(now ? { triage: triageBody(triage) } : {}),
    });

  const modes = (Object.keys(MODES) as Who[]).filter((m) => m !== 'known' || searches);

  return (
    <Dialog
      title={tr('تسجيل حالة طوارئ')}
      wide
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !ready}
          label={tr('تسجيل')}
          onSave={() => void submit()}
        />
      }
    >
      {alert}
      <div className="t-seg" role="group" aria-label={tr('المريض')}>
        {modes.map((k) => (
          <button key={k} type="button" aria-pressed={who === k} onClick={() => setWho(k)}>
            {tr(MODES[k])}
          </button>
        ))}
      </div>
      {who === 'known' ? (
        <PatientSearch chosen={chosen} onChoose={setChosen} />
      ) : (
        <div style={grid}>
          {who === 'new' ? (
            <Field
              label={tr('اسم المريض')}
              maxLength={200}
              value={person.name}
              onChange={(e) => setPerson({ ...person, name: e.target.value })}
            />
          ) : null}
          <SelectField
            label={tr('الجنس')}
            value={person.gender}
            onChange={(e) => setPerson({ ...person, gender: e.target.value })}
          >
            <option value="">{tr('غير محدد')}</option>
            {Object.entries(GENDER).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </SelectField>
          <Field
            label={who === 'unknown' ? tr('العمر التقديري بالسنوات') : tr('العمر بالسنوات')}
            inputMode="numeric"
            dir="ltr"
            value={person.age}
            onChange={(e) => setPerson({ ...person, age: latin(e.target.value) })}
          />
          {who === 'new' ? (
            <Field
              label={tr('الجوال (اختياري)')}
              inputMode="tel"
              dir="ltr"
              value={person.phone}
              onChange={(e) => setPerson({ ...person, phone: latin(e.target.value) })}
            />
          ) : null}
        </div>
      )}
      {(branches.data?.length ?? 0) > 1 ? (
        <SelectField label={tr('الفرع')} value={branch} onChange={(e) => setBranch(e.target.value)}>
          <option value="">{tr('فرع العيادة الأساسي')}</option>
          {branches.data!.map((b) => (
            <option key={b.id} value={b.id}>
              {b.nameAr}
            </option>
          ))}
        </SelectField>
      ) : null}
      <CaseFields value={value} onChange={setValue} />
      {triages ? (
        <label className="t-check">
          <input type="checkbox" checked={now} onChange={(e) => setNow(e.target.checked)} />
          {tr('إجراء الفرز الآن')}
        </label>
      ) : null}
      {now ? <TriageFields value={triage} onChange={setTriage} /> : null}
    </Dialog>
  );
}

/** Corrects what was taken at the door, and links an unidentified case to the right file. */
export function EditCaseDialog({ file, onClose, onSaved }: Saving & { file: EmergencyFile }) {
  const { may } = useClinicAccess();
  const [value, setValue] = useState<CaseValues>({
    arrival: file.arrival,
    companionName: file.companionName ?? '',
    companionPhone: file.companionPhone ?? '',
    complaint: file.complaint ?? '',
  });
  const [linked, setLinked] = useState<PatientRow | null>(null);
  const { busy, save, alert } = useSave(onSaved);
  return (
    <Dialog
      title={tr('تعديل بيانات الحالة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !companionOk(value)}
          onSave={() =>
            void save(
              `${ER}/${file.id}`,
              { ...trimmed(value), ...(linked ? { patientId: linked.id } : {}) },
              'PATCH',
            )
          }
        />
      }
    >
      {alert}
      {!file.bookingId && may('patients.view') ? (
        <>
          <p className="t-muted">
            {tr('المريض الحالي')}: {file.patient.name}. {tr('لربط الحالة بملف آخر ابحث عنه.')}
          </p>
          <PatientSearch chosen={linked} onChoose={setLinked} />
        </>
      ) : null}
      <CaseFields value={value} onChange={setValue} />
    </Dialog>
  );
}

function History({ file }: { file: EmergencyFile }) {
  if (!file.triages.length) return <p className="t-muted">{tr('لم يُفرز بعد')}</p>;
  return (
    <ol style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 12 }}>
      {file.triages.map((t) => (
        <li key={t.id}>
          <div className="t-row" style={{ flexWrap: 'wrap' }}>
            <LevelBadge level={t.level} />
            <span className="t-muted">
              <bdi>{formatDateTime(t.at)}</bdi> · <bdi>{t.by}</bdi>
            </span>
          </div>
          <Vitals triage={t} />
        </li>
      ))}
    </ol>
  );
}

export function TriageDialog({ row, onClose, onSaved }: Saving & { row: Emergency }) {
  const file = useLoad(() => api<EmergencyFile>(`${ER}/${row.id}`), row.id, CLINIC_ERRORS);
  const [value, setValue] = useState(emptyTriage);
  const { busy, save, alert } = useSave(onSaved);
  return (
    <Dialog
      title={`${tr('الفرز')} · ${row.patient.name}`}
      wide
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !triageReady(value)}
          onSave={() => void save(`${ER}/${row.id}/triage`, triageBody(value))}
        />
      }
    >
      {alert}
      <TriageFields value={value} onChange={setValue} />
      <h3 style={{ margin: '8px 0 0' }}>{tr('عمليات الفرز السابقة')}</h3>
      {file.data ? (
        <History file={file.data} />
      ) : (
        <Pending error={file.error} retry={file.reload} />
      )}
    </Dialog>
  );
}

export function AssignDialog({ row, onClose, onSaved }: Saving & { row: Emergency }) {
  const doctors = useDoctors();
  const [doctor, setDoctor] = useState('');
  const { busy, save, alert } = useSave(onSaved);
  const others = doctors.data?.filter((d) => d.isActive && d.id !== row.doctor?.id) ?? [];
  const picked = doctor || (others.length === 1 ? others[0]!.id : '');
  return (
    <Dialog
      title={`${row.doctor ? tr('تحويل إلى طبيب آخر') : tr('تعيين طبيب')} · ${row.patient.name}`}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !picked}
          label={row.doctor ? tr('تحويل') : tr('تعيين')}
          onSave={() => void save(`${ER}/${row.id}/doctor`, { doctorId: picked })}
        />
      }
    >
      {alert}
      {row.doctor ? (
        <p>
          {tr('الطبيب الحالي')}: {row.doctor.name}
        </p>
      ) : null}
      {!doctors.data ? (
        <Pending error={doctors.error} retry={doctors.reload} />
      ) : (
        <SelectField
          label={tr('الطبيب')}
          value={picked}
          onChange={(e) => setDoctor(e.target.value)}
        >
          <option value="">{tr('اختر الطبيب')}</option>
          {others.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </SelectField>
      )}
    </Dialog>
  );
}

export function CloseDialog({ row, onClose, onSaved }: Saving & { row: Emergency }) {
  const { may } = useClinicAccess();
  const medical = may('records.write') && Boolean(row.bookingId);
  const outcomes: Outcome[] = [
    ...(medical ? (['discharged', 'transferred', 'deceased'] as const) : []),
    ...(medical && may('inpatient.manage') ? (['admitted'] as const) : []),
    'left',
  ];
  const [outcome, setOutcome] = useState<Outcome | ''>('');
  const [note, setNote] = useState('');
  const [to, setTo] = useState('');
  const { busy, save, alert } = useSave(onSaved);
  const admits = outcome === 'admitted';
  const beds = useLoad(
    async () => (admits ? api<Bed[]>(`${CLN}/beds`) : []),
    String(admits),
    CLINIC_ERRORS,
  );
  const doctors = useDoctors();
  const [bed, setBed] = useState('');
  const [doctor, setDoctor] = useState('');
  const [reason, setReason] = useState('');
  const picked = doctor || row.doctor?.id || '';
  const free = beds.data?.filter((b) => b.isActive && !b.taken) ?? [];
  const ready =
    Boolean(outcome) &&
    (outcome !== 'transferred' || Boolean(to.trim())) &&
    (!admits || Boolean(bed && picked));

  const submit = () =>
    save(`${ER}/${row.id}/close`, {
      outcome,
      ...(note.trim() && may('records.write') ? { note: note.trim() } : {}),
      ...(outcome === 'transferred' ? { transferredTo: to.trim() } : {}),
      ...(admits
        ? {
            admission: {
              bedId: bed,
              doctorId: picked,
              ...(reason.trim() ? { reason: reason.trim() } : {}),
            },
          }
        : {}),
    });

  return (
    <Dialog
      title={`${tr('إنهاء الحالة')} · ${row.patient.name}`}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !ready}
          label={tr('إغلاق الحالة')}
          onSave={() => void submit()}
        />
      }
    >
      {alert}
      {row.feeDue || row.testsDue ? (
        <Alert
          tone="warn"
          title={tr('على الحالة مبالغ لم تُحصَّل. لا يمنع ذلك إغلاقها، ويمكن تحصيلها بعد الإغلاق.')}
        />
      ) : null}
      {medical ? null : (
        <p className="t-muted">{tr('باقي النتائج يسجلها الطبيب بعد تولي الحالة.')}</p>
      )}
      <SelectField
        label={tr('النتيجة النهائية')}
        value={outcome}
        onChange={(e) => setOutcome(e.target.value as Outcome)}
      >
        <option value="">{tr('اختر')}</option>
        {outcomes.map((o) => (
          <option key={o} value={o}>
            {tr(OUTCOME[o])}
          </option>
        ))}
      </SelectField>
      {outcome === 'transferred' ? (
        <Field
          label={tr('المنشأة المحوَّل إليها')}
          maxLength={200}
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
      ) : null}
      {admits ? (
        <>
          {!beds.data ? (
            <Pending error={beds.error} retry={beds.reload} />
          ) : (
            <SelectField label={tr('السرير')} value={bed} onChange={(e) => setBed(e.target.value)}>
              <option value="">{tr('اختر')}</option>
              {free.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.ward} · {b.name} ({b.branch.name})
                </option>
              ))}
            </SelectField>
          )}
          <SelectField
            label={tr('الطبيب المسؤول في القسم الداخلي')}
            value={picked}
            onChange={(e) => setDoctor(e.target.value)}
          >
            <option value="">{tr('اختر الطبيب')}</option>
            {(doctors.data ?? [])
              .filter((d) => d.isActive)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </SelectField>
          <Field
            label={tr('سبب الإدخال (اختياري)')}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </>
      ) : null}
      {may('records.write') ? (
        <div className="t-field">
          <label className="t-label" htmlFor="er-note">
            {tr('ملاحظة الإغلاق (اختياري)')}
          </label>
          <textarea
            id="er-note"
            className="t-input"
            rows={3}
            maxLength={4000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      ) : null}
    </Dialog>
  );
}

export function CancelDialog({ row, onClose, onSaved }: Saving & { row: Emergency }) {
  const [reason, setReason] = useState('');
  const { busy, save, alert } = useSave(onSaved);
  return (
    <Dialog
      title={`${tr('إلغاء تسجيل الحالة')} · ${row.patient.name}`}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !reason.trim()}
          label={tr('إلغاء التسجيل')}
          onSave={() => void save(`${ER}/${row.id}/cancel`, { reason: reason.trim() })}
        />
      }
    >
      {alert}
      <Field
        label={tr('سبب الإلغاء')}
        hint={tr('للحالات المسجلة بالخطأ فقط')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}

export function WristbandDialog({ row, onClose }: { row: Emergency; onClose: () => void }) {
  return (
    <Dialog
      title={tr('سوار المريض')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
            {tr('طباعة الملصق')}
          </button>
        </>
      }
    >
      <p>
        {row.patient.name} · <bdi>{row.patient.fileNo}</bdi> ·{' '}
        {tr('حالة رقم {n}', { n: row.caseNo })}
      </p>
      <WristbandPaper patient={row.patient} caseNo={row.caseNo} />
    </Dialog>
  );
}

export type CaseAction =
  'triage' | 'assign' | 'edit' | 'close' | 'cancel' | 'label' | 'fee' | 'tests';

/** One case with its assessments, its services and what can be done with it. */
export function CaseDialog({
  id,
  onClose,
  onAction,
  onChanged,
}: {
  id: string;
  onClose: () => void;
  onAction: (action: CaseAction, file: EmergencyFile) => void;
  onChanged: () => void;
}) {
  const { may, writable } = useClinicAccess();
  const file = useLoad(() => api<EmergencyFile>(`${ER}/${id}`), id, CLINIC_ERRORS);
  const c = file.data;
  const open = c ? isOpen(c) : false;
  const manage = writable && may('emergency.manage');
  const age = c ? ageOf(c.patient.birthDate, c.createdAt.slice(0, 10)) : null;

  const button = (action: CaseAction, label: string, tone = 'secondary') => (
    <button type="button" className={`t-btn t-btn-${tone}`} onClick={() => onAction(action, c!)}>
      {label}
    </button>
  );

  return (
    <Dialog
      title={c ? `${tr('حالة رقم {n}', { n: c.caseNo })} · ${c.patient.name}` : tr('الحالة')}
      wide
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      {!c ? (
        <Pending error={file.error} retry={file.reload} />
      ) : (
        <>
          <div className="t-row" style={{ flexWrap: 'wrap' }}>
            <LevelBadge level={c.level} />
            <span className={`t-badge ${CASE_STATUS[c.status].tone}`}>
              {tr(CASE_STATUS[c.status].text)}
            </span>
            {c.patient.hasAllergy ? (
              <span className="t-badge is-bad">{tr('لديه حساسية')}</span>
            ) : null}
          </div>
          <p className="t-muted">
            <bdi>{c.patient.fileNo}</bdi>
            {c.patient.gender ? ` · ${tr(GENDER[c.patient.gender])}` : ''}
            {age === null ? '' : ` · ${tr('العمر {n}', { n: age })}`}
            {c.patient.birthDate ? (
              <>
                {' · '}
                <bdi>{formatDate(c.patient.birthDate)}</bdi>
              </>
            ) : null}
          </p>
          <p>
            {tr('الوصول')}: <bdi>{formatDateTime(c.createdAt)}</bdi> · {tr(ARRIVAL[c.arrival])}
            {c.doctor ? ` · ${tr('الطبيب')}: ${c.doctor.name}` : ''}
          </p>
          {c.complaint ? (
            <p>
              {tr('الشكوى')}: {c.complaint}
            </p>
          ) : null}
          {c.companionName || c.companionPhone ? (
            <p>
              {tr('المرافق')}: {c.companionName} <bdi dir="ltr">{c.companionPhone}</bdi>
            </p>
          ) : null}
          {c.outcome ? (
            <p>
              {tr('النتيجة النهائية')}: {tr(OUTCOME[c.outcome])}
              {c.transferredTo ? ` · ${c.transferredTo}` : ''}
              {c.closedAt ? (
                <>
                  {' · '}
                  <bdi>{formatDateTime(c.closedAt)}</bdi>
                </>
              ) : null}
            </p>
          ) : null}
          {c.closingNote ? <p>{c.closingNote}</p> : null}
          <div className="t-row" style={{ flexWrap: 'wrap' }}>
            {manage && open && (may('nursing.write') || may('records.write'))
              ? button('triage', tr('فرز'))
              : null}
            {manage && open
              ? button('assign', c.doctor ? tr('تحويل إلى طبيب آخر') : tr('تعيين طبيب'))
              : null}
            {c.bookingId && may('records.view') ? (
              <Link className="t-btn t-btn-secondary" href={`/clinic/visits/${c.bookingId}`}>
                {tr('الكشف')}
              </Link>
            ) : null}
            {writable && c.feeDue && may('billing.collect')
              ? button('fee', tr('تحصيل الكشف'))
              : null}
            {writable && c.testsDue && may('billing.collect')
              ? button('tests', tr('تحصيل الفحوص والخدمات'))
              : null}
            {manage && open ? button('close', tr('إنهاء الحالة'), 'primary') : null}
            {button('label', tr('سوار المريض'), 'ghost')}
            {manage && open ? button('edit', tr('تعديل البيانات'), 'ghost') : null}
            {manage && c.status === 'waiting'
              ? button('cancel', tr('إلغاء التسجيل'), 'ghost')
              : null}
          </div>
          <h3 style={{ margin: '8px 0 0' }}>{tr('سجل الفرز')}</h3>
          <History file={c} />
          {c.bookingId && may('records.view') ? (
            <ServicesPanel
              base={`appointments/${c.bookingId}`}
              open={c.status === 'treating'}
              onChanged={onChanged}
            />
          ) : null}
        </>
      )}
    </Dialog>
  );
}
