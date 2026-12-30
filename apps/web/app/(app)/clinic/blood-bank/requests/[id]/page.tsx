'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AskDialog } from '../../../../../../components/clinic/ask-dialog';
import {
  ALLOCATION,
  COMPONENT,
  groupName,
  URGENCY,
  type Allocation,
  type BloodRequest,
} from '../../../../../../components/clinic/blood-data';
import {
  BedsideDialog,
  CompatibleDialog,
  FinishDialog,
  ReactionDialog,
} from '../../../../../../components/clinic/blood-dialogs';
import { BloodSlip } from '../../../../../../components/clinic/blood-paper';
import { CLN, useClinicAccess } from '../../../../../../components/clinic/data';
import { FormDialog } from '../../../../../../components/clinic/form-dialog';
import {
  errorText,
  Pending,
  StatusBadge,
  useLoad,
} from '../../../../../../components/purchases/common';
import { Alert, Field, SelectField } from '../../../../../../components/ui';
import { api } from '../../../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../../../lib/format';
import { tr } from '../../../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../../../lib/messages/clinic';

type Open =
  | { kind: 'cancel' | 'emergency' }
  | { kind: 'issue'; unitId: string; unitNo: string }
  | { kind: 'compatible'; unit: BloodRequest['allocations'][number]['unit'] }
  | {
      kind: 'return' | 'check' | 'start' | 'finish' | 'reaction' | 'bill';
      a: Allocation;
    };

const vitals = (v: { temperature: string; pulse: number; bp: string }) =>
  tr('الحرارة {t} · النبض {p} · الضغط {bp}', { t: v.temperature, p: v.pulse, bp: v.bp });

/** One request: crossmatch and reserve, issue, the bedside, and what followed. */
export default function BloodRequestPage() {
  const { id } = useParams<{ id: string }>();
  const { may, writable } = useClinicAccess();
  const file = useLoad(() => api<BloodRequest>(`${CLN}/blood/requests/${id}`), id, CLINIC_ERRORS);
  const [open, setOpen] = useState<Open | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const r = file.data;
  if (!r) return <Pending error={file.error} retry={file.reload} />;

  const bank = may('blood.manage') && writable;
  const doctor = may('records.write') && writable;
  const ward = (may('records.write') || may('nursing.write')) && writable;
  const done = () => {
    setOpen(null);
    file.reload();
  };
  const close = () => setOpen(null);
  async function send(path: string, body: object = {}) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/blood/${path}`, { method: 'POST', body });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    file.reload();
    setBusy(false);
  }
  const button = (label: string, onClick: () => void, tone = 't-btn-secondary') => (
    <button type="button" className={`t-btn ${tone}`} disabled={busy} onClick={onClick}>
      {label}
    </button>
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            {tr('طلب دم')} <bdi dir="ltr">{r.number}</bdi>
          </h1>
          <p className="t-muted">
            <Link href={`/clinic/patients/${r.patient.id}`}>
              <bdi>{r.patient.name}</bdi> · <bdi dir="ltr">{r.patient.fileNo}</bdi>
            </Link>
            {r.bed ? ` · ${r.bed}` : ''}
          </p>
        </div>
        <Link className="t-btn t-btn-ghost t-push" href="/clinic/blood-bank">
          {tr('رجوع')}
        </Link>
      </div>
      {!r.patient.group ? (
        <Alert tone="warn" title={tr('لم تُؤكَّد فصيلة دم المريض. تُؤكَّد من ملف المريض.')} />
      ) : null}
      {r.emergency ? (
        <Alert
          tone="bad"
          title={tr('صرف طارئ قبل التوافق (O سالب): {reason} · {by}', {
            reason: r.emergency.reason,
            by: r.emergency.by ?? '',
          })}
        />
      ) : null}
      {r.allocations
        .filter((a) => a.unit.barred && a.state === 'running')
        .map((a) => (
          <Alert
            key={a.id}
            tone="bad"
            title={tr('أوقف نقل الوحدة {unit} فورًا: فحص إيجابي لدى المتبرع.', {
              unit: a.unit.unitNo,
            })}
          />
        ))}
      {r.cancelled ? <Alert tone="warn" title={`${tr('الطلب ملغى')}: ${r.cancelReason}`} /> : null}
      {error ? <Alert tone="bad" title={error} /> : null}

      <div style={{ display: 'grid', gap: 16 }}>
        <section className="t-panel">
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            <div>
              <b>
                {tr(COMPONENT[r.component])} × {r.units}
              </b>{' '}
              · {tr(URGENCY[r.urgency])} · {tr('فصيلة المريض')}:{' '}
              <bdi dir="ltr">{r.patient.group ? groupName(r.patient.group) : '—'}</bdi>
            </div>
            <div>
              {tr('سبب الطلب')}: {r.reason}
            </div>
            {r.operation ? (
              <div>
                {tr('عملية')}: <bdi>{r.operation.name}</bdi> ·{' '}
                <bdi dir="ltr">{formatDate(r.operation.date)}</bdi>
              </div>
            ) : null}
            {r.emergencyNo ? <div>{tr('حالة الطوارئ {n}', { n: r.emergencyNo })}</div> : null}
            <small>
              <bdi>{r.by}</bdi> · <bdi dir="ltr">{formatDateTime(r.at)}</bdi> · {r.branch}
            </small>
            <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {r.emergency?.expired ? (
                <span className="t-badge is-bad">{tr('انتهى إذن الصرف الطارئ')}</span>
              ) : null}
              {doctor &&
              !r.cancelled &&
              (!r.emergency || r.emergency.expired) &&
              r.component === 'packed_red_cells'
                ? button(tr('إذن صرف طارئ'), () => setOpen({ kind: 'emergency' }))
                : null}
              {doctor && !r.cancelled
                ? button(tr('إلغاء الطلب'), () => setOpen({ kind: 'cancel' }), 't-btn-ghost')
                : null}
              {button(tr('طباعة إذن الطلب والصرف'), () => window.print(), 't-btn-ghost')}
            </div>
          </div>
        </section>

        {r.allocations.length ? (
          <section className="t-panel" aria-labelledby="h-units">
            <div className="t-panel-h">
              <h2 id="h-units">{tr('وحدات الطلب')}</h2>
            </div>
            <ul className="t-rows">
              {r.allocations.map((a) => (
                <li key={a.id} style={{ flexWrap: 'wrap' }}>
                  <span className="t-grow">
                    <b>
                      <bdi dir="ltr">{a.unit.unitNo}</bdi> ·{' '}
                      <bdi dir="ltr">{groupName(a.unit)}</bdi>
                    </b>
                    <small>
                      {tr('تنتهي')} <bdi dir="ltr">{formatDate(a.unit.expiresOn)}</bdi> ·{' '}
                      {a.compatible === null
                        ? tr('لم يُجرَ اختبار التوافق')
                        : a.compatible
                          ? tr('متوافقة')
                          : tr('غير متوافقة')}
                    </small>
                    {a.state === 'reserved' && a.reservedUntil ? (
                      <small>
                        {tr('الحجز حتى')} <bdi dir="ltr">{formatDateTime(a.reservedUntil)}</bdi>
                      </small>
                    ) : null}
                    {a.issuedAt ? (
                      <small>
                        {tr('صرفها')} <bdi>{a.issuedBy}</bdi> · {tr('استلمها')}{' '}
                        <bdi>{a.collectedBy}</bdi> ·{' '}
                        <bdi dir="ltr">{formatDateTime(a.issuedAt)}</bdi>
                      </small>
                    ) : null}
                    {a.checkedBy ? (
                      <small>
                        {tr('التحقق')}: <bdi>{a.checkedBy}</bdi>
                        {a.secondBy ? (
                          <>
                            {' '}
                            + <bdi>{a.secondBy}</bdi>
                          </>
                        ) : (
                          ` · ${tr('بانتظار الشخص الثاني')}`
                        )}
                      </small>
                    ) : null}
                    {a.pre ? <small>{`${tr('قبل النقل')}: ${vitals(a.pre)}`}</small> : null}
                    {a.post ? <small>{`${tr('بعد النقل')}: ${vitals(a.post)}`}</small> : null}
                    {a.endNote ? <small>{a.endNote}</small> : null}
                    {a.returnNote ? <small>{`${tr('أُعيدت')}: ${a.returnNote}`}</small> : null}
                    {a.reaction ? (
                      <small>
                        {a.incidentId ? (
                          <Link href={`/clinic/quality/${a.incidentId}`}>
                            {tr('بلاغ تفاعل')}: {a.reaction}
                          </Link>
                        ) : null}
                      </small>
                    ) : null}
                  </span>
                  <StatusBadge status={a.state} of={ALLOCATION} />
                  {a.unit.barred ? (
                    <span className="t-badge is-bad">{tr('فحص إيجابي لدى المتبرع')}</span>
                  ) : null}
                  {a.emergency && a.compatible === null && a.state !== 'returned' ? (
                    <span className="t-badge is-bad">{tr('التوافق معلّق')}</span>
                  ) : null}
                  {a.outdated ? (
                    <span className="t-badge is-bad">{tr('التوافق قبل تغيّر الفصيلة')}</span>
                  ) : null}
                  <span className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                    {bank && a.state === 'reserved' ? (
                      <>
                        {button(tr('صرف'), () =>
                          setOpen({ kind: 'issue', unitId: a.unit.id, unitNo: a.unit.unitNo }),
                        )}
                        {button(
                          tr('إلغاء الحجز'),
                          () => void send(`allocations/${a.id}/release`),
                          't-btn-ghost',
                        )}
                      </>
                    ) : null}
                    {bank &&
                    (a.compatible === null || a.outdated) &&
                    a.issuedAt &&
                    a.state !== 'returned' ? (
                      <>
                        {button(tr('متوافقة'), () => setOpen({ kind: 'compatible', unit: a.unit }))}
                        {button(
                          tr('غير متوافقة'),
                          () =>
                            void send(`requests/${id}/crossmatch`, {
                              unitId: a.unit.id,
                              compatible: false,
                            }),
                        )}
                      </>
                    ) : null}
                    {bank && a.state === 'issued'
                      ? button(tr('إرجاع'), () => setOpen({ kind: 'return', a }), 't-btn-ghost')
                      : null}
                    {ward && a.state === 'issued'
                      ? button(tr('التحقق الأول'), () => setOpen({ kind: 'check', a }))
                      : null}
                    {ward && a.state === 'issued' && a.checkedBy && !a.checkedByMe
                      ? button(tr('التحقق الثاني وبدء النقل'), () => setOpen({ kind: 'start', a }))
                      : null}
                    {ward && a.state === 'running'
                      ? button(tr('إنهاء النقل'), () => setOpen({ kind: 'finish', a }))
                      : null}
                    {ward && a.startedAt && !a.reaction
                      ? button(tr('بلاغ تفاعل'), () => setOpen({ kind: 'reaction', a }))
                      : null}
                    {writable && a.startedAt && !a.billed && r.services.length
                      ? button(
                          tr('إضافة إلى حساب المريض'),
                          () => setOpen({ kind: 'bill', a }),
                          't-btn-ghost',
                        )
                      : null}
                    {a.billed ? <span className="t-badge">{tr('أضيفت إلى الحساب')}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {bank && !r.cancelled && r.candidates.length ? (
          <section className="t-panel" aria-labelledby="h-free">
            <div className="t-panel-h">
              <h2 id="h-free">{tr('وحدات مناسبة في المخزون')}</h2>
            </div>
            <ul className="t-rows">
              {r.candidates.map((u) => (
                <li key={u.id} style={{ flexWrap: 'wrap' }}>
                  <span className="t-grow">
                    <b>
                      <bdi dir="ltr">{u.unitNo}</bdi> · <bdi dir="ltr">{groupName(u)}</bdi>
                    </b>
                    <small>
                      {u.place} · {tr('تنتهي')} <bdi dir="ltr">{formatDate(u.expiresOn)}</bdi>
                    </small>
                  </span>
                  {u.matches ? (
                    <>
                      {button(tr('توافق: حجز'), () => setOpen({ kind: 'compatible', unit: u }))}
                      {button(
                        tr('غير متوافقة'),
                        () =>
                          void send(`requests/${id}/crossmatch`, {
                            unitId: u.id,
                            compatible: false,
                          }),
                        't-btn-ghost',
                      )}
                    </>
                  ) : null}
                  {u.emergency
                    ? button(tr('صرف طارئ'), () =>
                        setOpen({ kind: 'issue', unitId: u.id, unitNo: u.unitNo }),
                      )
                    : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>

      <BloodSlip request={r} />
      {open?.kind === 'cancel' || open?.kind === 'emergency' ? (
        <AskDialog
          title={open.kind === 'cancel' ? tr('إلغاء الطلب') : tr('إذن صرف طارئ')}
          path={`${CLN}/blood/requests/${id}/${open.kind}`}
          asks={[
            {
              key: 'reason',
              label: open.kind === 'cancel' ? tr('سبب الإلغاء') : tr('السبب الطبي المكتوب'),
              type: 'long',
            },
          ]}
          onClose={close}
          onDone={done}
        />
      ) : null}
      {open?.kind === 'issue' ? (
        <IssueDialog
          requestId={id}
          unitId={open.unitId}
          unitNo={open.unitNo}
          onClose={close}
          onDone={done}
        />
      ) : null}
      {open?.kind === 'compatible' ? (
        <CompatibleDialog
          requestId={id}
          unit={open.unit}
          patient={r.patient}
          onClose={close}
          onDone={done}
        />
      ) : null}
      {open?.kind === 'return' ? <ReturnDialog a={open.a} onClose={close} onDone={done} /> : null}
      {open?.kind === 'bill' ? (
        <BillDialog a={open.a} services={r.services} onClose={close} onDone={done} />
      ) : null}
      {open?.kind === 'check' || open?.kind === 'start' ? (
        <BedsideDialog
          allocationId={open.a.id}
          step={open.kind}
          unit={open.a.unit}
          patient={r.patient}
          onClose={close}
          onDone={done}
        />
      ) : null}
      {open?.kind === 'finish' ? (
        <FinishDialog allocationId={open.a.id} onClose={close} onDone={done} />
      ) : null}
      {open?.kind === 'reaction' ? (
        <ReactionDialog allocationId={open.a.id} onClose={close} onDone={done} />
      ) : null}
    </>
  );
}

function IssueDialog({
  requestId,
  unitId,
  unitNo,
  onClose,
  onDone,
}: {
  requestId: string;
  unitId: string;
  unitNo: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [collectedBy, setCollectedBy] = useState('');
  return (
    <FormDialog
      title={tr('صرف الوحدة {unit}', { unit: unitNo })}
      path={`${CLN}/blood/requests/${requestId}/issue`}
      ready={Boolean(collectedBy.trim())}
      body={() => ({ unitId, collectedBy: collectedBy.trim() })}
      onClose={onClose}
      onDone={onDone}
    >
      <Field
        label={tr('اسم مستلم الوحدة')}
        value={collectedBy}
        maxLength={160}
        onChange={(e) => setCollectedBy(e.target.value)}
      />
    </FormDialog>
  );
}

function ReturnDialog({
  a,
  onClose,
  onDone,
}: {
  a: Allocation;
  onClose: () => void;
  onDone: () => void;
}) {
  const [restock, setRestock] = useState('');
  const [note, setNote] = useState('');
  return (
    <FormDialog
      title={tr('إرجاع الوحدة {unit}', { unit: a.unit.unitNo })}
      path={`${CLN}/blood/allocations/${a.id}/return`}
      ready={Boolean(restock && note.trim())}
      body={() => ({ restock: restock === 'stock', note: note.trim() })}
      onClose={onClose}
      onDone={onDone}
    >
      <SelectField
        label={tr('مصير الوحدة')}
        value={restock}
        onChange={(e) => setRestock(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        <option value="stock">{tr('تعود إلى المخزون (سليمة وخلال 30 دقيقة من الصرف)')}</option>
        <option value="discard">{tr('تُتلف')}</option>
      </SelectField>
      <Field
        label={tr('سبب الإرجاع')}
        value={note}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
      />
    </FormDialog>
  );
}

function BillDialog({
  a,
  services,
  onClose,
  onDone,
}: {
  a: Allocation;
  services: BloodRequest['services'];
  onClose: () => void;
  onDone: () => void;
}) {
  const [serviceId, setServiceId] = useState('');
  return (
    <FormDialog
      title={tr('إضافة إلى حساب المريض')}
      path={`${CLN}/blood/allocations/${a.id}/bill`}
      ready={Boolean(serviceId)}
      body={() => ({ serviceId })}
      onClose={onClose}
      onDone={onDone}
    >
      <SelectField
        label={tr('الخدمة')}
        value={serviceId}
        onChange={(e) => setServiceId(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        {services.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} · {s.price}
          </option>
        ))}
      </SelectField>
      <p className="t-muted">{tr('تُحصَّل مع الإقامة أو مع زيارة اليوم.')}</p>
    </FormDialog>
  );
}
