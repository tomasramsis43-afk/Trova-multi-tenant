'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { useSession } from '../../lib/session';
import { DialogButtons, errorText, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN } from './data';
import {
  ACKS,
  type Acks,
  type GiveOptions,
  type ImmunizationFile,
  type Vaccine,
} from './immunization-data';

/** Records a dose given here, taken from stock if the vaccine is linked to it, or elsewhere. */
export function DoseRecordDialog({
  patientId,
  file,
  vaccines,
  start,
  onClose,
  onSaved,
}: {
  patientId: string;
  file: ImmunizationFile;
  vaccines: Vaccine[];
  start?: { vaccineId: string; doseNo: number };
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const [requestId] = useState(() => crypto.randomUUID());
  const [vaccineId, setVaccine] = useState(start?.vaccineId ?? '');
  const [doseNo, setDose] = useState(String(start?.doseNo ?? 1));
  const [here, setHere] = useState(true);
  const [givenOn, setGivenOn] = useState(file.today);
  const [v, setV] = useState({
    lotNo: '',
    expiry: '',
    site: '',
    givenBy: '',
    outsidePlace: '',
    note: '',
    warehouseId: '',
    visit: '',
    service: '',
  });
  const [allergyAck, setAllergy] = useState(false);
  const [acks, setAcks] = useState<Acks>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = useLoad(
    async () =>
      vaccineId
        ? await api<GiveOptions>(
            `${CLN}/patients/${patientId}/immunization-options?vaccineId=${vaccineId}`,
          )
        : null,
    vaccineId,
    CLINIC_ERRORS,
  );
  const o = options.data;
  const stock = here && !!o?.fromStock;
  // Only a tracked item takes its lot and expiry from the store.
  const fromLot = stock && !!o?.tracked;
  const warehouseId = v.warehouseId || (o?.warehouses.length === 1 ? o.warehouses[0]!.id : '');
  const lots = o?.lots.filter((l) => l.warehouseId === warehouseId) ?? [];
  // A confirmation was given for what was on the form: it goes when that changes.
  const unconfirm = () => {
    setAcks({});
    setConfirm(null);
  };
  const set = (key: keyof typeof v) => (e: { target: { value: string } }) => {
    if (key === 'lotNo' || key === 'expiry' || key === 'warehouseId') unconfirm();
    setV((old) => ({ ...old, [key]: e.target.value }));
  };
  const number = Number(doseNo);
  const ready =
    vaccineId &&
    Number.isInteger(number) &&
    number >= 1 &&
    number <= 20 &&
    givenOn &&
    v.givenBy.trim() &&
    (!file.patient.allergies || allergyAck) &&
    (!stock || (warehouseId && (!o.tracked || v.lotNo)));

  async function save(more: typeof acks = acks) {
    setBusy(true);
    setError(null);
    const typed = (key: keyof typeof v) => (v[key].trim() ? { [key]: v[key].trim() } : {});
    try {
      await api(`${CLN}/patients/${patientId}/immunizations`, {
        method: 'POST',
        body: {
          id: requestId,
          vaccineId,
          doseNo: number,
          givenOn,
          here,
          givenBy: v.givenBy.trim(),
          ...typed('site'),
          ...typed('note'),
          ...typed('lotNo'),
          ...(stock ? { warehouseId } : {}),
          ...(fromLot ? {} : typed('expiry')),
          ...(here ? {} : typed('outsidePlace')),
          ...(file.patient.allergies ? { allergyAck } : {}),
          ...(here && v.visit && v.service
            ? { bill: { appointmentId: v.visit, serviceId: v.service } }
            : {}),
          ...more,
        },
      });
      onSaved();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;
      if (code && ACKS[code]) setConfirm(code);
      else setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={tr('تسجيل جرعة')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void save()} disabled={busy || !ready} />
      }
    >
      {error || options.error ? <Alert tone="bad" title={(error ?? options.error)!} /> : null}
      {confirm ? (
        <Alert tone="warn" title={tr(CLINIC_ERRORS[confirm]!)}>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => {
              const next = { ...acks, [ACKS[confirm]!]: true };
              setAcks(next);
              setConfirm(null);
              void save(next);
            }}
          >
            {tr('أؤكد وأسجل الجرعة')}
          </button>
        </Alert>
      ) : null}
      {file.patient.allergies ? (
        <Alert tone="warn" title={tr('حساسية مسجلة: {text}', { text: file.patient.allergies })}>
          <label className="t-row">
            <input
              type="checkbox"
              checked={allergyAck}
              onChange={(e) => setAllergy(e.target.checked)}
            />
            {tr('اطلعت على الحساسية المسجلة')}
          </label>
        </Alert>
      ) : null}
      <div style={grid}>
        <SelectField
          label={tr('اللقاح')}
          value={vaccineId}
          onChange={(e) => {
            setVaccine(e.target.value);
            unconfirm();
            setV((old) => ({ ...old, lotNo: '', warehouseId: '' }));
          }}
        >
          <option value="">{tr('اختر')}</option>
          {vaccines
            .filter((x) => x.isActive)
            .map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
        </SelectField>
        <Field
          label={tr('رقم الجرعة')}
          inputMode="numeric"
          value={doseNo}
          onChange={(e) => {
            setDose(e.target.value);
            unconfirm();
          }}
        />
        <SelectField
          label={tr('مكان الإعطاء')}
          value={here ? 'here' : 'elsewhere'}
          onChange={(e) => {
            setHere(e.target.value === 'here');
            unconfirm();
          }}
        >
          <option value="here">
            {tr('في {name}', { name: access.company.tradeName ?? access.company.legalName })}
          </option>
          <option value="elsewhere">{tr('في مكان آخر')}</option>
        </SelectField>
        <Field
          label={tr('تاريخ الإعطاء')}
          type="date"
          max={file.today}
          value={givenOn}
          onChange={(e) => {
            setGivenOn(e.target.value);
            unconfirm();
          }}
        />
        {stock ? (
          <SelectField label={tr('المستودع')} value={warehouseId} onChange={set('warehouseId')}>
            <option value="">{tr('اختر')}</option>
            {o.warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.nameAr}
              </option>
            ))}
          </SelectField>
        ) : null}
        {fromLot ? (
          <SelectField label={tr('رقم التشغيلة')} value={v.lotNo} onChange={set('lotNo')}>
            <option value="">{tr('اختر')}</option>
            {lots.map((l) => (
              <option key={l.lotCode} value={l.lotCode}>
                {l.lotCode}
                {l.expiry ? ` · ${l.expiry}` : ''}
              </option>
            ))}
          </SelectField>
        ) : (
          <Field
            label={tr('رقم التشغيلة')}
            maxLength={100}
            value={v.lotNo}
            onChange={set('lotNo')}
          />
        )}
        {fromLot ? null : (
          <Field
            label={tr('تاريخ انتهاء الصلاحية')}
            type="date"
            value={v.expiry}
            onChange={set('expiry')}
          />
        )}
        <Field label={tr('موضع الحقن')} maxLength={100} value={v.site} onChange={set('site')} />
        <Field
          label={tr('من أعطى الجرعة')}
          maxLength={200}
          value={v.givenBy}
          onChange={set('givenBy')}
        />
        {here ? null : (
          <Field
            label={tr('اسم المكان')}
            maxLength={200}
            value={v.outsidePlace}
            onChange={set('outsidePlace')}
          />
        )}
        <Field label={tr('ملاحظة')} maxLength={1000} value={v.note} onChange={set('note')} />
      </div>
      {here && o?.visits.length && o.services.length ? (
        <div style={grid}>
          <SelectField
            label={tr('إضافة خدمة للفاتورة (اختياري)')}
            value={v.service}
            onChange={set('service')}
          >
            <option value="">{tr('دون فاتورة')}</option>
            {o.services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SelectField>
          {v.service ? (
            <SelectField label={tr('على زيارة اليوم')} value={v.visit} onChange={set('visit')}>
              <option value="">{tr('اختر')}</option>
              {o.visits.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.doctor}
                </option>
              ))}
            </SelectField>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
