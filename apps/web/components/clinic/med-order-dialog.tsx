'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { MED_ROUTE } from '../../lib/labels';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { toIso } from '../maintenance/format';
import { DialogButtons, errorText, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { clock, clocks, CLN, minutesOf, type MedOrder, type MedRoute } from './data';

/** The ready-made schedules a doctor picks from. */
const SCHEDULES: Record<
  string,
  { text: string; kind: MedOrder['kind']; everyHours?: number; times?: number[] }
> = {
  d1: { text: 'مرة يوميًا', kind: 'times', times: [540] },
  d2: { text: 'مرتين يوميًا', kind: 'times', times: [540, 1260] },
  d3: { text: 'ثلاث مرات يوميًا', kind: 'times', times: [480, 840, 1200] },
  d4: { text: 'أربع مرات يوميًا', kind: 'times', times: [360, 720, 1080, 1320] },
  hs: { text: 'عند النوم', kind: 'times', times: [1320] },
  q4: { text: 'كل 4 ساعات', kind: 'interval', everyHours: 4 },
  q6: { text: 'كل 6 ساعات', kind: 'interval', everyHours: 6 },
  q8: { text: 'كل 8 ساعات', kind: 'interval', everyHours: 8 },
  q12: { text: 'كل 12 ساعة', kind: 'interval', everyHours: 12 },
  q24: { text: 'كل 24 ساعة', kind: 'interval', everyHours: 24 },
  interval: { text: 'كل عدد من الساعات', kind: 'interval' },
  times: { text: 'أوقات محددة', kind: 'times' },
  once: { text: 'جرعة واحدة', kind: 'once' },
  prn: { text: 'عند اللزوم', kind: 'prn' },
};

function presetOf(o: MedOrder): string {
  const found = Object.entries(SCHEDULES).find(
    ([, s]) =>
      s.kind === o.kind &&
      (s.everyHours === o.everyHours || o.kind === 'prn') &&
      (o.kind !== 'times' || s.times?.join() === o.times.join()),
  );
  return found?.[0] ?? (o.kind === 'times' ? 'times' : 'interval');
}

/** "08:00، 20:00" → minutes of the day; null when a part is not a time. */
function timesOf(text: string): number[] | null {
  const parts = latin(text)
    .split(/[,،\s]+/)
    .filter(Boolean)
    .map(minutesOf);
  return parts.length && parts.every((m) => m !== null) ? (parts as number[]) : null;
}

const hoursOk = (v: string) => /^\d{1,2}$/.test(v) && Number(v) >= 1 && Number(v) <= 72;

/** A new medication order, or a change to one: the old stops as the new begins. */
export function MedOrderDialog({
  admissionId,
  allergies,
  replacing,
  onClose,
  onSaved,
}: {
  admissionId: string;
  allergies: string | null;
  replacing?: MedOrder;
  onClose: () => void;
  onSaved: () => void;
}) {
  const old = replacing;
  const [q, setQ] = useState('');
  const items = useLoad(
    () =>
      api<{ id: string; nameAr: string }[]>(
        `${CLN}/admissions/${admissionId}/med-items${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`,
      ),
    q.trim(),
    CLINIC_ERRORS,
  );
  const [itemId, setItemId] = useState(old?.itemId ?? '');
  const [drug, setDrug] = useState(old?.drug ?? '');
  const [dose, setDose] = useState(old?.dose ?? '');
  const [route, setRoute] = useState<MedRoute>(old?.route ?? 'oral');
  const [preset, setPreset] = useState(old ? presetOf(old) : 'd1');
  const [hours, setHours] = useState(old?.everyHours ? String(old.everyHours) : '');
  const [times, setTimes] = useState(old?.times.map(clock).join(', ') ?? '');
  const [max, setMax] = useState(old?.maxPerDay ? String(old.maxPerDay) : '');
  const [reason, setReason] = useState(old?.reason ?? '');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [instructions, setInstructions] = useState(old?.instructions ?? '');
  const [why, setWhy] = useState('');
  const [warned, setWarned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = SCHEDULES[preset]!;
  const everyHours = chosen.everyHours ?? (hoursOk(hours) ? Number(hours) : undefined);
  const at = chosen.times ?? (preset === 'times' ? timesOf(times) : null);
  const ready =
    drug.trim() &&
    dose.trim() &&
    (chosen.kind !== 'interval' || everyHours) &&
    (chosen.kind !== 'times' || at) &&
    (chosen.kind !== 'prn' || (reason.trim() && (!hours || hoursOk(hours)))) &&
    (!max || /^\d{1,2}$/.test(max)) &&
    (!old || why.trim());

  async function submit() {
    setBusy(true);
    setError(null);
    const body = {
      ...(itemId ? { itemId } : {}),
      drug: drug.trim(),
      dose: dose.trim(),
      route,
      kind: chosen.kind,
      ...(chosen.kind === 'interval' ? { everyHours } : {}),
      ...(chosen.kind === 'times' ? { times: at } : {}),
      ...(chosen.kind === 'prn'
        ? {
            reason: reason.trim(),
            ...(hours ? { everyHours: Number(hours) } : {}),
            ...(max && Number(max) > 0 ? { maxPerDay: Number(max) } : {}),
          }
        : {}),
      ...(start ? { startAt: toIso(start) } : {}),
      ...(end ? { endAt: toIso(end) } : {}),
      ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
      ...(warned ? { allergyAck: true } : {}),
    };
    try {
      await api(
        old ? `${CLN}/med-orders/${old.id}/replace` : `${CLN}/admissions/${admissionId}/med-orders`,
        { method: 'POST', body: old ? { ...body, stopReason: why.trim() } : body },
      );
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ALLERGY_WARNING') setWarned(true);
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={old ? tr('تعديل أمر الدواء') : tr('أمر دواء جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !ready}
          label={warned ? tr('تأكيد الأمر رغم الحساسية') : tr('حفظ')}
          onSave={() => void submit()}
        />
      }
    >
      {allergies ? <Alert tone="bad" title={`${tr('الحساسية')}: ${allergies}`} /> : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('ابحث في أصناف المستودع')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <SelectField
          label={tr('الصنف (اختياري)')}
          value={itemId}
          onChange={(e) => {
            setItemId(e.target.value);
            setWarned(false);
            const name = items.data?.find((i) => i.id === e.target.value)?.nameAr;
            if (name) setDrug(name);
          }}
        >
          <option value="">{tr('بدون صنف')}</option>
          {old?.itemId && !items.data?.some((i) => i.id === old.itemId) ? (
            <option value={old.itemId}>{old.itemName}</option>
          ) : null}
          {items.data?.map((i) => (
            <option key={i.id} value={i.id}>
              {i.nameAr}
            </option>
          ))}
        </SelectField>
      </div>
      <Field
        label={tr('الدواء')}
        maxLength={200}
        value={drug}
        onChange={(e) => {
          setDrug(e.target.value);
          // Another drug is another warning.
          setWarned(false);
        }}
      />
      <div style={grid}>
        <Field
          label={tr('الجرعة')}
          placeholder={tr('مثل: 500 مجم')}
          maxLength={100}
          value={dose}
          onChange={(e) => setDose(e.target.value)}
        />
        <SelectField
          label={tr('طريقة الإعطاء')}
          value={route}
          onChange={(e) => setRoute(e.target.value as MedRoute)}
        >
          {Object.entries(MED_ROUTE).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('التكرار')}
          value={preset}
          onChange={(e) => setPreset(e.target.value)}
        >
          {Object.entries(SCHEDULES).map(([k, s]) => (
            <option key={k} value={k}>
              {tr(s.text)}
            </option>
          ))}
        </SelectField>
        {preset === 'interval' ? (
          <Field
            label={tr('كل كم ساعة')}
            inputMode="numeric"
            dir="ltr"
            value={hours}
            onChange={(e) => setHours(latin(e.target.value))}
          />
        ) : null}
        {preset === 'times' ? (
          <Field
            label={tr('الأوقات')}
            placeholder="08:00, 20:00"
            dir="ltr"
            value={times}
            error={times && !timesOf(times) ? tr('اكتبها هكذا: 14:30') : null}
            onChange={(e) => setTimes(latin(e.target.value))}
          />
        ) : null}
      </div>
      {chosen.kind === 'times' && preset !== 'times' ? (
        <p className="t-muted">
          {tr('الأوقات')}: {clocks(chosen.times!)}
        </p>
      ) : null}
      {chosen.kind === 'prn' ? (
        <div style={grid}>
          <Field
            label={tr('متى يُعطى')}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Field
            label={tr('أقل مدة بين جرعتين بالساعات (اختياري)')}
            inputMode="numeric"
            dir="ltr"
            value={hours}
            onChange={(e) => setHours(latin(e.target.value))}
          />
          <Field
            label={tr('أقصى عدد في اليوم (اختياري)')}
            inputMode="numeric"
            dir="ltr"
            value={max}
            onChange={(e) => setMax(latin(e.target.value))}
          />
        </div>
      ) : null}
      <div style={grid}>
        <Field
          label={tr('البداية (فارغ: الآن)')}
          type="datetime-local"
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
        <Field
          label={tr('النهاية (اختياري)')}
          type="datetime-local"
          value={end}
          onChange={(e) => setEnd(e.target.value)}
        />
      </div>
      <Field
        label={tr('تعليمات (اختياري)')}
        maxLength={1000}
        value={instructions}
        onChange={(e) => setInstructions(e.target.value)}
      />
      {old ? (
        <Field
          label={tr('سبب التعديل')}
          maxLength={500}
          value={why}
          onChange={(e) => setWhy(e.target.value)}
        />
      ) : null}
    </Dialog>
  );
}
