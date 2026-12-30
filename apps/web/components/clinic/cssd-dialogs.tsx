'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { useLoad } from '../purchases/common';
import { Field, SelectField } from '../ui';
import { Area } from './ask-dialog';
import { type OperationOption, type SetRow, type Sterilizer } from './cssd-data';
import { clock, CLN } from './data';
import { Check, FormDialog } from './form-dialog';

interface Props {
  onClose: () => void;
  onDone: () => void;
}

export function SetDialog({ set, ...p }: Props & { set?: SetRow }) {
  const [f, setF] = useState({
    code: set?.code ?? '',
    name: set?.name ?? '',
    contents: set?.contents ?? '',
    place: set?.place ?? '',
    sterileDays: set ? String(set.sterileDays) : '',
    isActive: set?.isActive ?? true,
  });
  const change = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const days = Number(f.sterileDays);
  return (
    <FormDialog
      title={set ? tr('تعديل طقم أدوات') : tr('طقم أدوات جديد')}
      path={set ? `${CLN}/cssd/sets/${set.id}` : `${CLN}/cssd/sets`}
      method={set ? 'PATCH' : 'POST'}
      ready={Boolean(
        /^[A-Za-z0-9][A-Za-z0-9/-]{0,29}$/.test(f.code) &&
        f.name.trim() &&
        f.contents.trim() &&
        Number.isInteger(days) &&
        days >= 1 &&
        days <= 730,
      )}
      body={() => ({
        code: f.code,
        name: f.name.trim(),
        contents: f.contents.trim(),
        place: f.place.trim() || null,
        sterileDays: days,
        ...(set ? { isActive: f.isActive } : {}),
      })}
      {...p}
    >
      <Field
        label={tr('الرمز (أرقام وحروف إنجليزية)')}
        value={f.code}
        dir="ltr"
        onChange={(e) => change({ code: e.target.value.trim() })}
      />
      <Field
        label={tr('اسم الطقم')}
        value={f.name}
        maxLength={160}
        onChange={(e) => change({ name: e.target.value })}
      />
      <Area
        label={tr('المحتويات (سطر لكل أداة وعددها)')}
        value={f.contents}
        max={4000}
        onChange={(contents) => change({ contents })}
      />
      <Field
        label={tr('مكان الحفظ')}
        value={f.place}
        maxLength={100}
        onChange={(e) => change({ place: e.target.value })}
      />
      <Field
        label={tr('مدة صلاحية التعقيم بالأيام')}
        value={f.sterileDays}
        inputMode="numeric"
        onChange={(e) => change({ sterileDays: e.target.value })}
      />
      {set ? (
        <Check
          label={tr('مستخدم')}
          checked={f.isActive}
          onChange={(isActive) => change({ isActive })}
        />
      ) : null}
    </FormDialog>
  );
}

export function SterilizerDialog({ sterilizer: s, ...p }: Props & { sterilizer?: Sterilizer }) {
  const [f, setF] = useState({
    name: s?.name ?? '',
    place: s?.place ?? '',
    biologicalRequired: s?.biologicalRequired ?? true,
    isActive: s?.isActive ?? true,
  });
  const change = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  return (
    <FormDialog
      title={s ? tr('تعديل جهاز تعقيم') : tr('جهاز تعقيم جديد')}
      path={s ? `${CLN}/cssd/sterilizers/${s.id}` : `${CLN}/cssd/sterilizers`}
      method={s ? 'PATCH' : 'POST'}
      ready={Boolean(f.name.trim())}
      body={() => ({
        name: f.name.trim(),
        place: f.place.trim() || null,
        biologicalRequired: f.biologicalRequired,
        ...(s ? { isActive: f.isActive } : {}),
      })}
      {...p}
    >
      <Field
        label={tr('الاسم')}
        value={f.name}
        maxLength={100}
        onChange={(e) => change({ name: e.target.value })}
      />
      <Field
        label={tr('المكان')}
        value={f.place}
        maxLength={100}
        onChange={(e) => change({ place: e.target.value })}
      />
      <Check
        label={tr('لا يُصرف شيء من دوراته قبل قراءة المؤشر الحيوي')}
        checked={f.biologicalRequired}
        onChange={(biologicalRequired) => change({ biologicalRequired })}
      />
      {s ? (
        <Check
          label={tr('في الخدمة')}
          checked={f.isActive}
          onChange={(isActive) => change({ isActive })}
        />
      ) : null}
    </FormDialog>
  );
}

export function LoadDialog({
  sterilizers,
  packed,
  ...p
}: Props & { sterilizers: Sterilizer[]; packed: SetRow[] }) {
  const working = sterilizers.filter((s) => s.isActive);
  const [sterilizerId, setSterilizer] = useState(working[0]?.id ?? '');
  const [programme, setProgramme] = useState('');
  const [cycleNo, setCycle] = useState('');
  const [bio, setBio] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const required = working.find((s) => s.id === sterilizerId)?.biologicalRequired;
  return (
    <FormDialog
      title={tr('دورة تعقيم جديدة')}
      path={`${CLN}/cssd/loads`}
      ready={Boolean(sterilizerId && programme.trim() && ids.length && /^\d{0,6}$/.test(cycleNo))}
      body={() => ({
        sterilizerId,
        programme: programme.trim(),
        setIds: ids,
        ...(cycleNo ? { cycleNo: Number(cycleNo) } : {}),
        ...(bio ? { biologicalRequired: true } : {}),
      })}
      {...p}
    >
      <SelectField
        label={tr('جهاز التعقيم')}
        value={sterilizerId}
        onChange={(e) => setSterilizer(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        {working.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('البرنامج')}
        value={programme}
        maxLength={100}
        onChange={(e) => setProgramme(e.target.value)}
      />
      <Field
        label={tr('رقم الدورة على الجهاز (فارغ: التالي)')}
        value={cycleNo}
        inputMode="numeric"
        onChange={(e) => setCycle(e.target.value)}
      />
      {required ? null : (
        <Check
          label={tr('هذه الدورة تحتاج مؤشرًا حيويًا (زرعات مثلًا)')}
          checked={bio}
          onChange={setBio}
        />
      )}
      <b>{tr('الأطقم المغلّفة')}</b>
      {packed.length ? (
        packed.map((s) => (
          <Check
            key={s.id}
            label={`${s.code} · ${s.name}`}
            checked={ids.includes(s.id)}
            onChange={(on) => setIds((x) => (on ? [...x, s.id] : x.filter((i) => i !== s.id)))}
          />
        ))
      ) : (
        <p className="t-muted">{tr('لا توجد أطقم مغلّفة.')}</p>
      )}
    </FormDialog>
  );
}

export function ResultDialog({ loadId, ...p }: Props & { loadId: string }) {
  const [f, setF] = useState({
    temperature: '',
    minutes: '',
    pressureKpa: '',
    physical: '',
    chemical: '',
  });
  const change = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const minutes = Number(f.minutes);
  const indicator = (label: string, value: string, set: (v: string) => void) => (
    <SelectField label={label} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{tr('اختر')}</option>
      <option value="pass">{tr('ناجح')}</option>
      <option value="fail">{tr('فاشل')}</option>
    </SelectField>
  );
  return (
    <FormDialog
      title={tr('نتيجة الدورة')}
      path={`${CLN}/cssd/loads/${loadId}/result`}
      ready={Boolean(
        /^\d{2,3}(\.\d)?$/.test(f.temperature) &&
        Number.isInteger(minutes) &&
        minutes >= 1 &&
        minutes <= 1440 &&
        /^\d{0,3}$/.test(f.pressureKpa) &&
        f.physical &&
        f.chemical,
      )}
      body={() => ({
        temperature: f.temperature,
        minutes,
        ...(f.pressureKpa ? { pressureKpa: Number(f.pressureKpa) } : {}),
        physicalPass: f.physical === 'pass',
        chemicalPass: f.chemical === 'pass',
      })}
      {...p}
    >
      <Field
        label={tr('درجة الحرارة (مئوية)')}
        value={f.temperature}
        inputMode="decimal"
        onChange={(e) => change({ temperature: e.target.value })}
      />
      <Field
        label={tr('الزمن بالدقائق')}
        value={f.minutes}
        inputMode="numeric"
        onChange={(e) => change({ minutes: e.target.value })}
      />
      <Field
        label={tr('الضغط بالكيلوباسكال (اختياري)')}
        value={f.pressureKpa}
        inputMode="numeric"
        onChange={(e) => change({ pressureKpa: e.target.value })}
      />
      {indicator(tr('المؤشر الفيزيائي (قراءات الجهاز)'), f.physical, (physical) =>
        change({ physical }),
      )}
      {indicator(tr('المؤشر الكيميائي'), f.chemical, (chemical) => change({ chemical }))}
    </FormDialog>
  );
}

/** Where a sterile set goes: an operation on the list, or a ward by name. */
export function IssueDialog({ set, ...p }: Props & { set: SetRow }) {
  const operations = useLoad(
    () => api<OperationOption[]>(`${CLN}/cssd/operations`),
    set.id,
    CLINIC_ERRORS,
  );
  const [operationId, setOperation] = useState('');
  const [ward, setWard] = useState('');
  return (
    <FormDialog
      title={tr('صرف الطقم {code}', { code: set.code })}
      path={`${CLN}/cssd/sets/${set.id}/issue`}
      ready={Boolean(operationId) !== Boolean(ward.trim())}
      body={() => (operationId ? { operationId } : { ward: ward.trim() })}
      {...p}
    >
      <SelectField
        label={tr('إلى عملية مجدولة')}
        value={operationId}
        onChange={(e) => setOperation(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        {(operations.data ?? []).map((o) => (
          <option key={o.id} value={o.id}>
            {formatDate(o.date)} {o.startMinute === null ? '' : clock(o.startMinute)} · {o.patient}
            {o.room ? ` · ${o.room}` : ''}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('أو إلى قسم')}
        value={ward}
        maxLength={100}
        onChange={(e) => setWard(e.target.value)}
      />
    </FormDialog>
  );
}
