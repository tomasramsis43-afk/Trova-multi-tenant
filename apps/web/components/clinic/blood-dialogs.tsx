'use client';

import { useState } from 'react';
import { tr } from '../../lib/i18n';
import { Alert, Field, SelectField } from '../ui';
import { Area } from './ask-dialog';
import {
  BEDSIDE,
  COMPONENT,
  groupName,
  QUESTIONS,
  SCREENS,
  URGENCY,
  type BloodRequest,
  type Component,
  type Group,
  type PatientBlood,
} from './blood-data';
import { CLN } from './data';
import { INCIDENT_SEVERITY } from './quality-data';
import { Check, FormDialog } from './form-dialog';

interface Props {
  onClose: () => void;
  onDone: () => void;
}

function GroupFields({
  abo,
  rh,
  set,
}: {
  abo: string;
  rh: string;
  set: (abo: string, rh: string) => void;
}) {
  return (
    <>
      <SelectField label={tr('الفصيلة')} value={abo} onChange={(e) => set(e.target.value, rh)}>
        <option value="">{tr('اختر')}</option>
        {['O', 'A', 'B', 'AB'].map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </SelectField>
      <SelectField
        label={tr('العامل الريسوسي')}
        value={rh}
        onChange={(e) => set(abo, e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        <option value="+">{tr('موجب')}</option>
        <option value="-">{tr('سالب')}</option>
      </SelectField>
    </>
  );
}

/** A unit from an outside bank, or from one of the hospital's own donations. */
export function UnitDialog({
  donation,
  ...p
}: Props & { donation?: { id: string; date: string } }) {
  const [f, setF] = useState({
    unitNo: '',
    component: donation ? 'whole_blood' : 'packed_red_cells',
    abo: '',
    rh: '',
    volumeMl: '',
    collectedOn: donation?.date ?? '',
    expiresOn: '',
    sourceName: '',
    place: '',
  });
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const volume = /^\d{1,4}$/.test(f.volumeMl);
  return (
    <FormDialog
      title={tr('إضافة وحدة دم')}
      path={`${CLN}/blood/units`}
      ready={Boolean(
        /^[A-Za-z0-9][A-Za-z0-9/-]{0,39}$/.test(f.unitNo) &&
        f.abo &&
        f.rh &&
        volume &&
        f.collectedOn &&
        f.expiresOn &&
        f.place.trim() &&
        (donation || f.sourceName.trim()),
      )}
      body={() => ({
        unitNo: f.unitNo,
        component: f.component,
        abo: f.abo,
        rhPositive: f.rh === '+',
        volumeMl: Number(f.volumeMl),
        collectedOn: f.collectedOn,
        expiresOn: f.expiresOn,
        place: f.place.trim(),
        ...(donation ? { donationId: donation.id } : { sourceName: f.sourceName.trim() }),
      })}
      {...p}
    >
      <Field
        label={tr('رقم الوحدة (أرقام وحروف إنجليزية)')}
        value={f.unitNo}
        dir="ltr"
        onChange={(e) => set({ unitNo: e.target.value.trim() })}
      />
      <SelectField
        label={tr('المكوّن')}
        value={f.component}
        onChange={(e) => set({ component: e.target.value })}
      >
        {Object.entries(COMPONENT).map(([k, v]) => (
          <option key={k} value={k}>
            {tr(v)}
          </option>
        ))}
      </SelectField>
      <GroupFields abo={f.abo} rh={f.rh} set={(abo, rh) => set({ abo, rh })} />
      <Field
        label={tr('الحجم (مل)')}
        value={f.volumeMl}
        inputMode="numeric"
        onChange={(e) => set({ volumeMl: e.target.value })}
      />
      <Field
        label={tr('تاريخ السحب')}
        type="date"
        value={f.collectedOn}
        disabled={Boolean(donation)}
        onChange={(e) => set({ collectedOn: e.target.value })}
      />
      <Field
        label={tr('تاريخ انتهاء الصلاحية')}
        type="date"
        value={f.expiresOn}
        onChange={(e) => set({ expiresOn: e.target.value })}
      />
      {donation ? null : (
        <Field
          label={tr('المصدر (بنك دم أو مورد)')}
          value={f.sourceName}
          maxLength={160}
          onChange={(e) => set({ sourceName: e.target.value })}
        />
      )}
      <Field
        label={tr('مكان الحفظ')}
        value={f.place}
        maxLength={100}
        onChange={(e) => set({ place: e.target.value })}
      />
    </FormDialog>
  );
}

export function ScreeningDialog({ unitId, ...p }: Props & { unitId: string }) {
  const [v, setV] = useState<Record<string, string>>({});
  return (
    <FormDialog
      title={tr('نتيجة فحص العدوى')}
      path={`${CLN}/blood/units/${unitId}/screening`}
      ready={Object.keys(SCREENS).every((k) => v[k])}
      body={() => Object.fromEntries(Object.keys(SCREENS).map((k) => [k, v[k] === 'positive']))}
      {...p}
    >
      {Object.entries(SCREENS).map(([k, label]) => (
        <SelectField
          key={k}
          label={tr(label)}
          value={v[k] ?? ''}
          onChange={(e) => setV((x) => ({ ...x, [k]: e.target.value }))}
        >
          <option value="">{tr('اختر')}</option>
          <option value="negative">{tr('سلبي')}</option>
          <option value="positive">{tr('إيجابي')}</option>
        </SelectField>
      ))}
    </FormDialog>
  );
}

export function DonorDialog(p: Props) {
  const [f, setF] = useState({ name: '', phone: '', nationalId: '', birthDate: '', gender: '' });
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  return (
    <FormDialog
      title={tr('متبرع جديد')}
      path={`${CLN}/blood/donors`}
      ready={Boolean(f.name.trim())}
      body={() =>
        Object.fromEntries(Object.entries(f).flatMap(([k, v]) => (v.trim() ? [[k, v.trim()]] : [])))
      }
      {...p}
    >
      <Field
        label={tr('الاسم')}
        value={f.name}
        maxLength={160}
        onChange={(e) => set({ name: e.target.value })}
      />
      <Field
        label={tr('الجوال')}
        value={f.phone}
        dir="ltr"
        onChange={(e) => set({ phone: e.target.value })}
      />
      <Field
        label={tr('رقم الهوية')}
        value={f.nationalId}
        maxLength={30}
        onChange={(e) => set({ nationalId: e.target.value })}
      />
      <Field
        label={tr('تاريخ الميلاد')}
        type="date"
        value={f.birthDate}
        onChange={(e) => set({ birthDate: e.target.value })}
      />
      <SelectField
        label={tr('الجنس')}
        value={f.gender}
        onChange={(e) => set({ gender: e.target.value })}
      >
        <option value="">{tr('اختر')}</option>
        <option value="male">{tr('ذكر')}</option>
        <option value="female">{tr('أنثى')}</option>
      </SelectField>
    </FormDialog>
  );
}

/** Every question answered; any «no» records a refused visit. */
export function DonationDialog({ donorId, ...p }: Props & { donorId: string }) {
  const [v, setV] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const keys = Object.keys(QUESTIONS);
  return (
    <FormDialog
      title={tr('أسئلة الأهلية وتسجيل التبرع')}
      path={`${CLN}/blood/donors/${donorId}/donations`}
      ready={keys.every((k) => v[k])}
      body={() => ({
        answers: Object.fromEntries(keys.map((k) => [k, v[k] === 'yes'])),
        ...(note.trim() ? { note: note.trim() } : {}),
      })}
      {...p}
    >
      {Object.entries(QUESTIONS).map(([k, label]) => (
        <SelectField
          key={k}
          label={tr(label)}
          value={v[k] ?? ''}
          onChange={(e) => setV((x) => ({ ...x, [k]: e.target.value }))}
        >
          <option value="">{tr('اختر')}</option>
          <option value="yes">{tr('نعم')}</option>
          <option value="no">{tr('لا')}</option>
        </SelectField>
      ))}
      {keys.some((k) => v[k] === 'no') ? (
        <Alert tone="warn" title={tr('سيُسجَّل رفض التبرع في ملف المتبرع.')} />
      ) : null}
      <Area label={tr('ملاحظة (اختياري)')} value={note} onChange={setNote} />
    </FormDialog>
  );
}

export function GroupDialog({
  patientId,
  changedFrom,
  ...p
}: Props & { patientId: string; changedFrom: string | null }) {
  const [f, setF] = useState({ abo: '', rh: '', note: '' });
  const changed = changedFrom !== null && f.abo && f.rh && `${f.abo}${f.rh}` !== changedFrom;
  return (
    <FormDialog
      title={tr('تأكيد فصيلة دم المريض')}
      path={`${CLN}/patients/${patientId}/blood-group`}
      ready={Boolean(f.abo && f.rh && (!changed || f.note.trim()))}
      body={() => ({
        abo: f.abo,
        rhPositive: f.rh === '+',
        ...(f.note.trim() ? { note: f.note.trim() } : {}),
      })}
      {...p}
    >
      <GroupFields abo={f.abo} rh={f.rh} set={(abo, rh) => setF((v) => ({ ...v, abo, rh }))} />
      {changed ? (
        <Alert
          tone="bad"
          title={tr('تختلف عن الفصيلة المسجلة {group}. اذكر السبب، ويُلغى حجز الوحدات.', {
            group: changedFrom,
          })}
        />
      ) : null}
      <Area
        label={tr('ملاحظة (العينة أو الطريقة)')}
        value={f.note}
        max={500}
        onChange={(note) => setF((v) => ({ ...v, note }))}
      />
    </FormDialog>
  );
}

export function RequestDialog({
  patientId,
  data,
  onDone,
  onClose,
}: Props & { patientId: string; data: PatientBlood }) {
  const links = [
    ...data.links.operations.map((o) => ({
      key: `operationId:${o.id}`,
      label: `${tr('عملية')}: ${o.name} · ${o.date}`,
      branchId: o.branchId,
    })),
    ...data.links.admissions.map((a) => ({
      key: `admissionId:${a.id}`,
      label: tr('الإقامة الحالية'),
      branchId: a.branchId,
    })),
    ...data.links.emergencies.map((e) => ({
      key: `emergencyId:${e.id}`,
      label: tr('حالة الطوارئ {n}', { n: e.caseNo }),
      branchId: e.branchId,
    })),
  ];
  const [f, setF] = useState({
    link: links[0]?.key ?? '',
    branchId: '',
    component: 'packed_red_cells' as Component,
    units: '1',
    urgency: 'routine',
    reason: '',
    emergencyReason: '',
  });
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const link = links.find((l) => l.key === f.link);
  const branchId = link?.branchId ?? (f.branchId || data.branches[0]?.id);
  const units = Number(f.units);
  const emergency = f.urgency === 'emergency' && f.component === 'packed_red_cells';
  return (
    <FormDialog
      title={tr('طلب نقل دم')}
      path={`${CLN}/blood/requests`}
      ready={Boolean(
        branchId && f.reason.trim() && Number.isInteger(units) && units >= 1 && units <= 20,
      )}
      body={() => {
        const [key, id] = f.link.split(':');
        return {
          patientId,
          branchId,
          component: f.component,
          units,
          urgency: f.urgency,
          reason: f.reason.trim(),
          ...(id ? { [key!]: id } : {}),
          ...(emergency && f.emergencyReason.trim()
            ? { emergencyReason: f.emergencyReason.trim() }
            : {}),
        };
      }}
      onClose={onClose}
      onDone={onDone}
    >
      <SelectField
        label={tr('مرتبط بـ')}
        value={f.link}
        onChange={(e) => set({ link: e.target.value })}
      >
        <option value="">{tr('دون ربط')}</option>
        {links.map((l) => (
          <option key={l.key} value={l.key}>
            {l.label}
          </option>
        ))}
      </SelectField>
      {!link && data.branches.length > 1 ? (
        <SelectField
          label={tr('الفرع')}
          value={branchId}
          onChange={(e) => set({ branchId: e.target.value })}
        >
          {data.branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.nameAr}
            </option>
          ))}
        </SelectField>
      ) : null}
      <SelectField
        label={tr('المكوّن')}
        value={f.component}
        onChange={(e) => set({ component: e.target.value as Component })}
      >
        {Object.entries(COMPONENT).map(([k, v]) => (
          <option key={k} value={k}>
            {tr(v)}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('عدد الوحدات')}
        value={f.units}
        inputMode="numeric"
        onChange={(e) => set({ units: e.target.value })}
      />
      <SelectField
        label={tr('درجة الاستعجال')}
        value={f.urgency}
        onChange={(e) => set({ urgency: e.target.value })}
      >
        {Object.entries(URGENCY).map(([k, v]) => (
          <option key={k} value={k}>
            {tr(v)}
          </option>
        ))}
      </SelectField>
      <Area
        label={tr('سبب الطلب')}
        value={f.reason}
        max={1000}
        onChange={(reason) => set({ reason })}
      />
      {emergency ? (
        <Area
          label={tr('سبب الصرف الطارئ قبل التوافق (O سالب)')}
          value={f.emergencyReason}
          max={1000}
          onChange={(emergencyReason) => set({ emergencyReason })}
        />
      ) : null}
    </FormDialog>
  );
}

const VITALS = /^(3\d|4[0-4])(\.\d)?$/;
const BP = /^\d{2,3}\/\d{2,3}$/;

function useVitals() {
  const [v, setV] = useState({ temperature: '', pulse: '', bp: '' });
  const pulse = Number(v.pulse);
  return {
    valid:
      VITALS.test(v.temperature) &&
      Number.isInteger(pulse) &&
      pulse >= 20 &&
      pulse <= 300 &&
      BP.test(v.bp),
    value: () => ({ temperature: v.temperature, pulse, bp: v.bp }),
    fields: (
      <>
        <Field
          label={tr('الحرارة')}
          value={v.temperature}
          inputMode="decimal"
          onChange={(e) => setV((x) => ({ ...x, temperature: e.target.value }))}
        />
        <Field
          label={tr('النبض')}
          value={v.pulse}
          inputMode="numeric"
          onChange={(e) => setV((x) => ({ ...x, pulse: e.target.value }))}
        />
        <Field
          label={tr('ضغط الدم (مثل 120/80)')}
          value={v.bp}
          dir="ltr"
          onChange={(e) => setV((x) => ({ ...x, bp: e.target.value }))}
        />
      </>
    ),
  };
}

/** Who is in the bed and the two groups, read before anything is confirmed. */
function Who({ patient, unit }: { patient: BloodRequest['patient']; unit: Group }) {
  return (
    <div>
      <div>
        {tr('المريض')}: <b>{patient.name}</b> · <bdi dir="ltr">{patient.fileNo}</bdi>
      </div>
      <div>
        {tr('فصيلة المريض')}:{' '}
        <b dir="ltr">{patient.group ? groupName(patient.group) : tr('لم تُؤكَّد بعد')}</b> ·{' '}
        {tr('فصيلة الوحدة')}: <b dir="ltr">{groupName(unit)}</b>
      </div>
    </div>
  );
}

/** A compatible result reserves or clears a unit: asked for twice. */
export function CompatibleDialog({
  requestId,
  unit,
  patient,
  ...p
}: Props & {
  requestId: string;
  unit: Group & { id: string; unitNo: string };
  patient: BloodRequest['patient'];
}) {
  return (
    <FormDialog
      title={tr('تأكيد توافق الوحدة {unit}', { unit: unit.unitNo })}
      path={`${CLN}/blood/requests/${requestId}/crossmatch`}
      ready
      body={() => ({ unitId: unit.id, compatible: true })}
      {...p}
    >
      <Who patient={patient} unit={unit} />
      <Alert tone="warn" title={tr('أكّد فقط بعد اختبار التوافق على عينة هذا المريض.')} />
    </FormDialog>
  );
}

/** One of the two at the bedside: the first writes the readings, the second starts. */
export function BedsideDialog({
  allocationId,
  step,
  unit,
  patient,
  ...p
}: Props & {
  allocationId: string;
  step: 'check' | 'start';
  unit: Group & { unitNo: string };
  patient: BloodRequest['patient'];
}) {
  const { unitNo } = unit;
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const vitals = useVitals();
  const keys = Object.keys(BEDSIDE);
  return (
    <FormDialog
      title={
        step === 'check'
          ? tr('التحقق الأول عند السرير: الوحدة {unit}', { unit: unitNo })
          : tr('التحقق الثاني وبدء النقل: الوحدة {unit}', { unit: unitNo })
      }
      path={`${CLN}/blood/allocations/${allocationId}/${step}`}
      ready={keys.every((k) => ticked[k]) && (step === 'start' || vitals.valid)}
      body={() => ({
        confirmed: Object.fromEntries(keys.map((k) => [k, true])),
        ...(step === 'check' ? { vitals: vitals.value() } : {}),
      })}
      {...p}
    >
      <Who patient={patient} unit={unit} />
      {Object.entries(BEDSIDE).map(([k, label]) => (
        <Check
          key={k}
          label={tr(label)}
          checked={Boolean(ticked[k])}
          onChange={(on) => setTicked((x) => ({ ...x, [k]: on }))}
        />
      ))}
      {step === 'check' ? vitals.fields : null}
    </FormDialog>
  );
}

export function FinishDialog({ allocationId, ...p }: Props & { allocationId: string }) {
  const vitals = useVitals();
  const [note, setNote] = useState('');
  return (
    <FormDialog
      title={tr('إنهاء نقل الدم')}
      path={`${CLN}/blood/allocations/${allocationId}/finish`}
      ready={vitals.valid}
      body={() => ({ vitals: vitals.value(), ...(note.trim() ? { note: note.trim() } : {}) })}
      {...p}
    >
      {vitals.fields}
      <Area label={tr('ملاحظة (اختياري)')} value={note} onChange={setNote} />
    </FormDialog>
  );
}

export function ReactionDialog({ allocationId, ...p }: Props & { allocationId: string }) {
  const [f, setF] = useState({ symptoms: '', severity: 'moderate', action: '' });
  return (
    <FormDialog
      title={tr('بلاغ تفاعل نقل دم')}
      path={`${CLN}/blood/allocations/${allocationId}/reaction`}
      ready={Boolean(f.symptoms.trim())}
      body={() => ({
        symptoms: f.symptoms.trim(),
        severity: f.severity,
        ...(f.action.trim() ? { action: f.action.trim() } : {}),
      })}
      {...p}
    >
      <Alert tone="bad" title={tr('أوقف النقل وأبلغ الطبيب وبنك الدم فورًا.')} />
      <Area
        label={tr('الأعراض')}
        value={f.symptoms}
        onChange={(symptoms) => setF((x) => ({ ...x, symptoms }))}
      />
      <SelectField
        label={tr('درجة الخطورة')}
        value={f.severity}
        onChange={(e) => setF((x) => ({ ...x, severity: e.target.value }))}
      >
        {Object.entries(INCIDENT_SEVERITY)
          .filter(([k]) => k !== 'near_miss')
          .map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
      </SelectField>
      <Area
        label={tr('ما تم فورًا (اختياري)')}
        value={f.action}
        max={1000}
        onChange={(action) => setF((x) => ({ ...x, action }))}
      />
    </FormDialog>
  );
}
