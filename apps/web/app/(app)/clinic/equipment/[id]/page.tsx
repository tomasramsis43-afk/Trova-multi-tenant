'use client';

import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Attachments } from '../../../../../components/attachments/attachments';
import { AskDialog } from '../../../../../components/clinic/ask-dialog';
import { CLN, useClinicAccess } from '../../../../../components/clinic/data';
import { DevicePaper } from '../../../../../components/clinic/device-paper';
import {
  CHECK,
  CRITICALITY,
  DEVICE_ASKS,
  DEVICE_STATUS,
  EVENT,
  type DeviceFile,
} from '../../../../../components/clinic/equipment-data';
import { Pending, StatusBadge, useLoad } from '../../../../../components/purchases/common';
import { Empty } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../../lib/messages/clinic';

const DeviceDialog = dynamic(
  () => import('../../../../../components/clinic/device-dialog').then((m) => m.DeviceDialog),
  { ssr: false },
);
const PlansDialog = dynamic(
  () => import('../../../../../components/clinic/check-dialogs').then((m) => m.PlansDialog),
  { ssr: false },
);
const CheckDialog = dynamic(
  () => import('../../../../../components/clinic/check-dialogs').then((m) => m.CheckDialog),
  { ssr: false },
);

type Open = 'edit' | 'plans' | 'check' | keyof typeof DEVICE_ASKS | null;

/** One device: its file, its planned checks and everything that happened to it. */
export default function DevicePage() {
  const { id } = useParams<{ id: string }>();
  const { may, writable } = useClinicAccess();
  const file = useLoad(() => api<DeviceFile>(`${CLN}/devices/${id}`), id, CLINIC_ERRORS);
  const [open, setOpen] = useState<Open>(null);
  const [files, setFiles] = useState<string | null>(null);
  const d = file.data;
  if (!d) return <Pending error={file.error} retry={file.reload} />;
  const inService = writable && d.status !== 'retired';
  const manage = inService && may('equipment.manage');
  const close = () => setOpen(null);
  const done = () => {
    setOpen(null);
    file.reload();
  };
  const facts: [string, string | null][] = [
    [tr('الرمز'), d.code],
    [tr('الفئة'), d.category],
    [tr('الشركة المصنعة'), d.manufacturer],
    [tr('الطراز'), d.model],
    [tr('الرقم التسلسلي'), d.serial],
    [tr('المكان'), [d.branch, d.place].filter(Boolean).join(' · ')],
    [tr('المورد'), d.supplier],
    [tr('تاريخ الشراء'), d.purchaseDate && formatDate(d.purchaseDate)],
    [tr('نهاية الضمان'), d.warrantyUntil && formatDate(d.warrantyUntil)],
    [tr('الأصل الثابت المرتبط'), d.asset],
    [tr('درجة الأهمية'), tr(CRITICALITY[d.criticality])],
  ];
  const button = (what: Open, text: string, primary = false) => (
    <button
      type="button"
      className={`t-btn ${primary ? 't-btn-primary' : 't-btn-secondary'}`}
      onClick={() => setOpen(what)}
    >
      {text}
    </button>
  );

  return (
    <>
      <div className="t-ph">
        <h1>{d.name}</h1>
        <div className="t-row t-push" style={{ flexWrap: 'wrap', gap: 8 }}>
          <StatusBadge status={d.status} of={DEVICE_STATUS} />
          {inService ? button('faults', tr('الإبلاغ عن عطل'), !manage) : null}
          {manage && d.status === 'out_of_order' ? button('repair-start', tr('بدء الإصلاح')) : null}
          {manage && d.status !== 'working' ? button('repaired', tr('إتمام الإصلاح'), true) : null}
          {manage && d.plans.length ? button('check', tr('تسجيل فحص'), true) : null}
          {manage ? button('plans', tr('الفحوص الدورية')) : null}
          {manage ? button('edit', tr('تعديل')) : null}
          {manage ? button('retire', tr('إخراج من الخدمة')) : null}
          <button type="button" className="t-btn t-btn-secondary" onClick={() => window.print()}>
            {tr('طباعة سجل الجهاز')}
          </button>
        </div>
      </div>
      <section className="t-panel">
        <div className="t-panel-b">
          <dl>
            {facts
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k} className="t-row">
                  <dt className="t-muted">{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
          </dl>
          {d.plans.map((p) => (
            <p key={p.kind} className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <b>{tr(CHECK[p.kind])}</b>
              <span>{tr('كل {days} يومًا', { days: p.intervalDays })}</span>
              <bdi dir="ltr">{formatDate(p.nextDue)}</bdi>
              {p.nextDue < d.today && d.status !== 'retired' ? (
                <span className="t-badge is-bad">{tr('متأخر')}</span>
              ) : null}
            </p>
          ))}
        </div>
      </section>
      <section className="t-panel" aria-labelledby="h-history">
        <div className="t-panel-h">
          <h2 id="h-history">{tr('سجل الجهاز')}</h2>
        </div>
        {d.events.length ? (
          <ul className="t-rows">
            {d.events.map((e) => (
              <li key={e.id} style={{ flexWrap: 'wrap' }}>
                <span className="t-grow">
                  <b>
                    {tr(EVENT[e.kind])}
                    {e.checkKind ? `: ${tr(CHECK[e.checkKind])}` : ''}
                  </b>
                  <small>
                    <bdi dir="ltr">{formatDate(e.date)}</bdi>
                    {e.doneBy ? ` · ${e.doneBy}` : ''}
                    {e.notes ? ` · ${e.notes}` : ''}
                    {e.recordedBy ? ` · ${tr('سجّله {name}', { name: e.recordedBy })}` : ''}
                  </small>
                </span>
                {e.passed === null ? null : (
                  <span className={`t-badge ${e.passed ? 'is-ok' : 'is-bad'}`}>
                    {e.passed ? tr('ناجح') : tr('غير ناجح')}
                  </span>
                )}
                {e.kind === 'check' ? (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost"
                    onClick={() => setFiles(files === e.id ? null : e.id)}
                  >
                    {tr('الشهادة')}
                  </button>
                ) : null}
                {files === e.id ? (
                  <div style={{ flexBasis: '100%' }}>
                    <Attachments
                      kind="clinic-device-checks"
                      id={e.id}
                      canWrite={writable && may('equipment.manage')}
                      canDelete={false}
                    />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <Empty title={tr('لم يُسجل شيء بعد.')} icon="info" />
        )}
      </section>
      <DevicePaper device={d} />
      {open === 'edit' ? <DeviceDialog device={d} onClose={close} onSaved={done} /> : null}
      {open === 'plans' ? <PlansDialog device={d} onClose={close} onSaved={done} /> : null}
      {open === 'check' ? <CheckDialog device={d} onClose={close} onSaved={done} /> : null}
      {open && open in DEVICE_ASKS ? (
        <DeviceAsk
          what={open as keyof typeof DEVICE_ASKS}
          device={d}
          onClose={close}
          onDone={done}
        />
      ) : null}
    </>
  );
}

function DeviceAsk({
  what,
  device,
  onClose,
  onDone,
}: {
  what: keyof typeof DEVICE_ASKS;
  device: DeviceFile;
  onClose: () => void;
  onDone: () => void;
}) {
  const { title, asks } = DEVICE_ASKS[what];
  return (
    <AskDialog
      title={tr(title)}
      path={`${CLN}/devices/${device.id}/${what}`}
      asks={asks.map((a) => ({
        ...a,
        label: tr(a.label),
        initial: a.type === 'date' ? device.today : undefined,
      }))}
      onClose={onClose}
      onDone={onDone}
    />
  );
}
