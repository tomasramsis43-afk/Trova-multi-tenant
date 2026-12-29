'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AdmitDialog } from '../../../../components/clinic/admit-dialog';
import {
  CLN,
  useClinicAccess,
  type AdmissionRow,
  type Bed,
  type Department,
  type DischargeCheck,
  type Procedure,
} from '../../../../components/clinic/data';
import { DueDoses } from '../../../../components/clinic/due-doses';
import { StayFeeDialog } from '../../../../components/clinic/stay-fee-dialog';
import { WatchBadges } from '../../../../components/clinic/watch-badges';
import { latin } from '../../../../components/inventory/common';
import {
  DialogButtons,
  errorText,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDate } from '../../../../lib/format';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';
import { DepositDialog } from '../../../../components/clinic/deposit-dialog';
import { tr } from '../../../../lib/i18n';

const PRICE = /^\d{1,12}(\.\d{1,3})?$/;

export default function InpatientPage() {
  const { may, writable } = useClinicAccess();
  const sees = may('inpatient.manage');
  // A discharge on the bed board shows in the list below without a press.
  const [changes, setChanges] = useState(0);
  const [tab, setTab] = useState<'beds' | 'doses'>('beds');
  const records = may('records.view');
  return (
    <>
      <div className="t-ph">
        <h1>{tr('القسم الداخلي والجراحة')}</h1>
      </div>
      {records ? (
        <div className="t-seg" role="group" aria-label={tr('عرض')} style={{ marginBottom: 12 }}>
          <button type="button" aria-pressed={tab === 'beds'} onClick={() => setTab('beds')}>
            {tr('الأسرّة والمرضى')}
          </button>
          <button type="button" aria-pressed={tab === 'doses'} onClick={() => setTab('doses')}>
            {tr('الجرعات المستحقة')}
          </button>
        </div>
      ) : null}
      {tab === 'doses' ? (
        <DueDoses canRecord={writable && (may('records.write') || may('nursing.write'))} />
      ) : (
        <>
          {sees || may('setup.manage') ? (
            <Beds writable={writable} onChanged={() => setChanges((n) => n + 1)} />
          ) : null}
          {sees || may('billing.collect') ? <Discharged key={changes} writable={writable} /> : null}
          {may('setup.manage') ? <Procedures writable={writable} /> : null}
        </>
      )}
    </>
  );
}

function Beds({ writable, onChanged }: { writable: boolean; onChanged: () => void }) {
  const { may } = useClinicAccess();
  const beds = useLoad(() => api<Bed[]>(`${CLN}/beds`), '', CLINIC_ERRORS);
  const [deposit, setDeposit] = useState<{
    id: string;
    patient: string;
    admitted: boolean;
  } | null>(null);
  const [admit, setAdmit] = useState<Bed | null>(null);
  const [edit, setEdit] = useState<Bed | 'new' | null>(null);
  const setup = may('setup.manage') && writable;
  return (
    <section className="t-panel" aria-labelledby="h-beds">
      <div className="t-panel-h">
        <h2 id="h-beds">{tr('الأسرّة')}</h2>
        {setup ? (
          <button type="button" className="t-btn t-btn-ghost t-push" onClick={() => setEdit('new')}>
            {tr('سرير جديد')}
          </button>
        ) : null}
      </div>
      {!beds.data ? (
        <Pending error={beds.error} retry={beds.reload} />
      ) : beds.data.length ? (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('السرير')}</th>
                <th>{tr('المريض')}</th>
                <th>{tr('سعر الليلة')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {beds.data.map((b) => (
                <tr key={b.id}>
                  <td data-label={tr('السرير')} className="c-title">
                    {b.ward} · {b.name} <span className="t-muted">{b.branch.name}</span>
                    {b.isActive ? null : <span className="t-badge is-bad">{tr('موقوف')}</span>}
                  </td>
                  <td data-label={tr('المريض')}>
                    {b.occupant ? (
                      <>
                        {may('records.view') ? (
                          <Link href={`/clinic/inpatient/${b.occupant.admissionId}`}>
                            {b.occupant.patient}
                          </Link>
                        ) : (
                          b.occupant.patient
                        )}{' '}
                        <span className="t-muted">
                          {b.occupant.doctor} · {formatDate(b.occupant.since)}
                        </span>
                        <WatchBadges watch={b.occupant.watch} />
                      </>
                    ) : b.taken ? (
                      <span className="t-badge is-warn">{tr('مشغول')}</span>
                    ) : (
                      <span className="t-badge is-ok">{tr('شاغر')}</span>
                    )}
                  </td>
                  <td data-label={tr('سعر الليلة')}>{formatAmount(b.dailyPrice, 2)}</td>
                  <td>
                    {writable && may('inpatient.manage') && !b.taken && b.isActive ? (
                      <button
                        type="button"
                        className="t-btn t-btn-secondary"
                        onClick={() => setAdmit(b)}
                      >
                        {tr('إدخال مريض')}
                      </button>
                    ) : null}
                    {writable && may('inpatient.manage') && b.occupant ? (
                      <StayActions
                        bed={b}
                        beds={beds.data!}
                        onChanged={() => {
                          beds.reload();
                          onChanged();
                        }}
                      />
                    ) : null}
                    {may('billing.collect') && b.occupant ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost"
                        onClick={() =>
                          setDeposit({
                            id: b.occupant!.admissionId,
                            patient: b.occupant!.patient,
                            admitted: true,
                          })
                        }
                      >
                        {tr('الدفعة المقدمة')}
                      </button>
                    ) : null}
                    {setup ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost"
                        onClick={() => setEdit(b)}
                      >
                        {tr('تعديل')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={tr('أضف الأسرّة وسعر الليلة لكل سرير')} icon="info" />
      )}
      {deposit ? (
        <DepositDialog
          admissionId={deposit.id}
          patient={deposit.patient}
          admitted={deposit.admitted}
          onClose={() => setDeposit(null)}
        />
      ) : null}
      {admit ? (
        <AdmitDialog
          bed={admit}
          onClose={() => setAdmit(null)}
          onSaved={() => {
            setAdmit(null);
            beds.reload();
          }}
        />
      ) : null}
      {edit ? (
        <BedDialog
          bed={edit === 'new' ? undefined : edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            beds.reload();
          }}
        />
      ) : null}
    </section>
  );
}

/** Move to another bed, discharge, or undo an admission made by mistake. */
function StayActions({ bed, beds, onChanged }: { bed: Bed; beds: Bed[]; onChanged: () => void }) {
  const { may } = useClinicAccess();
  const [open, setOpen] = useState<'transfer' | 'discharge' | null>(null);
  const [to, setTo] = useState('');
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const free = beds.filter((b) => b.isActive && !b.taken && b.branch.id === bed.branch.id);
  const url = `${CLN}/admissions/${bed.occupant!.admissionId}`;
  const [undoing, setUndoing] = useState(false);
  const [check, setCheck] = useState<DischargeCheck | null>(null);

  async function loadCheck() {
    try {
      setCheck(await api<DischargeCheck>(`${url}/discharge-check`));
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
  }

  async function cancelTest(orderId: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/orders/${orderId}/cancel`, { method: 'POST', body: {} });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    await loadCheck();
    setBusy(false);
  }

  function show(what: 'transfer' | 'discharge') {
    setError(null);
    setTo('');
    setUndoing(false);
    setOpen(what);
    setCheck(null);
    if (what === 'discharge') void loadCheck();
  }

  async function send(path: string, body: object) {
    setBusy(true);
    setError(null);
    try {
      await api(`${url}/${path}`, { method: 'POST', body });
      setOpen(null);
      onChanged();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <>
      <button type="button" className="t-btn t-btn-ghost" onClick={() => show('transfer')}>
        {tr('نقل')}
      </button>
      <button type="button" className="t-btn t-btn-secondary" onClick={() => show('discharge')}>
        {tr('خروج')}
      </button>
      {open ? (
        <Dialog
          title={`${open === 'transfer' ? tr('نقل') : tr('خروج')} · ${bed.occupant!.patient}`}
          onClose={() => setOpen(null)}
          footer={
            <DialogButtons
              onClose={() => setOpen(null)}
              disabled={busy || (open === 'transfer' && !to)}
              label={open === 'transfer' ? tr('نقل') : tr('تأكيد الخروج')}
              onSave={() =>
                void (open === 'transfer'
                  ? send('transfer', { bedId: to })
                  : send('discharge', summary.trim() ? { summary: summary.trim() } : {}))
              }
            />
          }
        >
          {error ? <Alert tone="bad" title={error} /> : null}
          {open === 'transfer' ? (
            <SelectField label={tr('إلى سرير')} value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">{tr('اختر')}</option>
              {free.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.ward} · {b.name}
                </option>
              ))}
            </SelectField>
          ) : (
            <>
              {check?.pendingTests ? (
                <Alert
                  tone="warn"
                  title={tr('فحوص بانتظار النتيجة: {n}. تُحتسب في الفاتورة وتُسجَّل نتائجها لاحقًا.', {
                    n: check.pendingTests,
                  })}
                />
              ) : null}
              {check?.tests.length && may('records.write') ? (
                <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
                  {check.tests.map((t) => (
                    <li key={t.id} className="t-row" style={{ flexWrap: 'wrap' }}>
                      <span>{t.name}</span>
                      <button
                        type="button"
                        className="t-linkbtn t-push"
                        disabled={busy}
                        onClick={() => void cancelTest(t.id)}
                      >
                        {tr('إلغاء الطلب')}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {check?.medOrders ? (
                <p>{tr('تُوقف أوامر الأدوية السارية عند الخروج: {n}', { n: check.medOrders })}</p>
              ) : null}
              {may('records.write') && check?.hasSummary ? (
                <p>
                  {tr('ملخص الخروج محفوظ في ملف المريض.')}{' '}
                  <Link href={`/clinic/inpatient/${bed.occupant!.admissionId}`}>
                    {tr('ملف الإقامة')}
                  </Link>
                </p>
              ) : may('records.write') ? (
                <div className="t-field">
                  <label className="t-label" htmlFor="summary">
                    {tr('ملخص الخروج (اختياري)')}
                  </label>
                  <textarea
                    id="summary"
                    className="t-input"
                    rows={5}
                    maxLength={4000}
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                  />
                </div>
              ) : null}
              <button
                type="button"
                className="t-linkbtn"
                disabled={busy}
                onClick={() => (undoing ? void send('cancel', {}) : setUndoing(true))}
              >
                {undoing ? tr('اضغط مرة أخرى لتأكيد إلغاء الإدخال') : tr('إلغاء إدخال سُجِّل بالخطأ')}
              </button>
            </>
          )}
        </Dialog>
      ) : null}
    </>
  );
}

function Discharged({ writable }: { writable: boolean }) {
  const { may } = useClinicAccess();
  const list = useLoad(
    () => api<AdmissionRow[]>(`${CLN}/admissions?status=discharged`),
    '',
    CLINIC_ERRORS,
  );
  const [collect, setCollect] = useState<string | null>(null);
  const [deposits, setDeposits] = useState<AdmissionRow | null>(null);
  const [adjust, setAdjust] = useState<AdmissionRow | null>(null);
  return (
    <section className="t-panel" aria-labelledby="h-out">
      <div className="t-panel-h">
        <h2 id="h-out">{tr('المغادرون')}</h2>
        <button type="button" className="t-btn t-btn-ghost t-push" onClick={list.reload}>
          {tr('تحديث')}
        </button>
      </div>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : list.data.length ? (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('المريض')}</th>
                <th>{tr('الخروج')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.map((a) => (
                <tr key={a.id}>
                  <td data-label={tr('المريض')} className="c-title">
                    {may('records.view') ? (
                      <Link href={`/clinic/inpatient/${a.id}`}>{a.patient}</Link>
                    ) : (
                      a.patient
                    )}{' '}
                    <span className="t-muted">{a.fileNo}</span>
                  </td>
                  <td data-label={tr('الخروج')}>
                    {a.dischargedDay ? formatDate(a.dischargedDay) : null}
                  </td>
                  <td>
                    {a.due && writable && may('billing.collect') ? (
                      <button
                        type="button"
                        className="t-btn t-btn-secondary"
                        onClick={() => setCollect(a.id)}
                      >
                        {tr('تحصيل')}
                      </button>
                    ) : a.due ? (
                      <span className="t-badge is-warn">{tr('لم يُحصّل')}</span>
                    ) : null}
                    {may('billing.collect') ? (
                      <button type="button" className="t-linkbtn" onClick={() => setDeposits(a)}>
                        {tr('الدفعة المقدمة')}
                      </button>
                    ) : null}
                    {a.adjustable && writable && may('billing.adjust') ? (
                      <button type="button" className="t-linkbtn" onClick={() => setAdjust(a)}>
                        {tr('تعديل الحساب')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={tr('لا يوجد خروج بعد')} icon="info" />
      )}
      {deposits ? (
        <DepositDialog
          admissionId={deposits.id}
          patient={deposits.patient}
          admitted={false}
          onClose={() => setDeposits(null)}
        />
      ) : null}
      {adjust ? (
        <AdjustDialog
          row={adjust}
          onClose={() => setAdjust(null)}
          onSaved={() => {
            setAdjust(null);
            list.reload();
          }}
        />
      ) : null}
      {collect ? (
        <StayFeeDialog
          admissionId={collect}
          onClose={() => setCollect(null)}
          onSaved={() => {
            setCollect(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

/** A new total with its reason, kept in the audit log. Refused once an invoice stands. */
function AdjustDialog({
  row,
  onClose,
  onSaved,
}: {
  row: AdmissionRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [total, setTotal] = useState(row.total ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/admissions/${row.id}/total`, {
        method: 'POST',
        body: { total, reason: reason.trim() },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={`${tr('تعديل الحساب')} · ${row.patient}`}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !PRICE.test(total) || !reason.trim()}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('الإجمالي الجديد')}
        hint={tr('شامل الضريبة')}
        inputMode="decimal"
        dir="ltr"
        value={total}
        onChange={(e) => setTotal(latin(e.target.value))}
      />
      <Field
        label={tr('السبب')}
        maxLength={300}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}

function BedDialog({
  bed,
  onClose,
  onSaved,
}: {
  bed?: Bed;
  onClose: () => void;
  onSaved: () => void;
}) {
  const departments = useLoad(() => api<Department[]>(`${CLN}/departments`), '', CLINIC_ERRORS);
  const branches = [
    ...new Map((departments.data ?? []).map((d) => [d.branch.id, d.branch])).values(),
  ];
  const [branch, setBranch] = useState('');
  const [ward, setWard] = useState(bed?.ward ?? '');
  const [name, setName] = useState(bed?.name ?? '');
  const [price, setPrice] = useState(bed?.dailyPrice ?? '');
  const [active, setActive] = useState(bed?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = branch || branches[0]?.id || '';

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const body = { ward: ward.trim(), name: name.trim(), dailyPrice: price };
      await api(bed ? `${CLN}/beds/${bed.id}` : `${CLN}/beds`, {
        method: bed ? 'PATCH' : 'POST',
        body: bed ? { ...body, isActive: active } : { ...body, branchId: picked },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={bed ? tr('تعديل سرير') : tr('سرير جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !ward.trim() || !name.trim() || !PRICE.test(price) || (!bed && !picked)}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {bed ? null : departments.data && !branches.length ? (
        <Alert tone="info" title={tr('أضف قسمًا أولًا من صفحة الأطباء.')} />
      ) : branches.length > 1 ? (
        <SelectField label={tr('الفرع')} value={picked} onChange={(e) => setBranch(e.target.value)}>
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      <Field
        label={tr('القسم أو الغرفة')}
        maxLength={100}
        value={ward}
        onChange={(e) => setWard(e.target.value)}
      />
      <Field
        label={tr('رقم السرير')}
        maxLength={100}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={tr('سعر الليلة')}
        hint={tr('شامل الضريبة')}
        inputMode="decimal"
        dir="ltr"
        value={price}
        onChange={(e) => setPrice(latin(e.target.value))}
      />
      {bed ? (
        <label className="t-check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {tr('سارية')}
        </label>
      ) : null}
    </Dialog>
  );
}

function Procedures({ writable }: { writable: boolean }) {
  const list = useLoad(() => api<Procedure[]>(`${CLN}/procedures`), '', CLINIC_ERRORS);
  const [open, setOpen] = useState<Procedure | 'new' | null>(null);
  return (
    <section className="t-panel" aria-labelledby="h-proc">
      <div className="t-panel-h">
        <h2 id="h-proc">{tr('قائمة العمليات الجراحية وأسعارها')}</h2>
        {writable ? (
          <button type="button" className="t-btn t-btn-ghost t-push" onClick={() => setOpen('new')}>
            {tr('عملية جراحية جديدة')}
          </button>
        ) : null}
      </div>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : list.data.length ? (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('العملية')}</th>
                <th>{tr('السعر')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.map((p) => (
                <tr key={p.id}>
                  <td data-label={tr('العملية')} className="c-title">
                    {p.name}
                    {p.isActive ? null : <span className="t-badge is-bad">{tr('موقوف')}</span>}
                  </td>
                  <td data-label={tr('السعر')}>{formatAmount(p.price, 2)}</td>
                  <td>
                    {writable ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost"
                        onClick={() => setOpen(p)}
                      >
                        {tr('تعديل')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={tr('أضف العمليات الجراحية التي تُجريها وأسعارها')} icon="info" />
      )}
      {open ? (
        <ProcedureDialog
          procedure={open === 'new' ? undefined : open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function ProcedureDialog({
  procedure,
  onClose,
  onSaved,
}: {
  procedure?: Procedure;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(procedure?.name ?? '');
  const [price, setPrice] = useState(procedure?.price ?? '');
  const [active, setActive] = useState(procedure?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(procedure ? `${CLN}/procedures/${procedure.id}` : `${CLN}/procedures`, {
        method: procedure ? 'PATCH' : 'POST',
        body: { name: name.trim(), price, ...(procedure ? { isActive: active } : {}) },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={procedure ? tr('تعديل عملية') : tr('عملية جراحية جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !name.trim() || !PRICE.test(price)}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('اسم العملية')}
        maxLength={160}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={tr('السعر')}
        hint={tr('شامل الضريبة')}
        inputMode="decimal"
        dir="ltr"
        value={price}
        onChange={(e) => setPrice(latin(e.target.value))}
      />
      {procedure ? (
        <label className="t-check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {tr('سارية')}
        </label>
      ) : null}
    </Dialog>
  );
}
