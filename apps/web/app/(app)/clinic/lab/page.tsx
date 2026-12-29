'use client';

import { useState } from 'react';
import {
  CLN,
  KIND,
  useClinicAccess,
  type ClinicTest,
  type QueuedOrder,
  type TestKind,
} from '../../../../components/clinic/data';
import { SampleLabelPaper } from '../../../../components/clinic/lab-paper';
import { ReportDialog } from '../../../../components/clinic/report-dialog';
import { ResultDialog } from '../../../../components/clinic/result-dialog';
import { ResultBadges } from '../../../../components/clinic/result-table';
import { TestItemsDialog } from '../../../../components/clinic/test-items-dialog';
import { latin } from '../../../../components/inventory/common';
import {
  DialogButtons,
  errorText,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDateTime } from '../../../../lib/format';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';
import { tr } from '../../../../lib/i18n';

export default function ClinicLabPage() {
  const { may, writable } = useClinicAccess();
  return (
    <>
      <div className="t-ph">
        <h1>{tr('المختبر والأشعة')}</h1>
      </div>
      {may('lab.manage') ? <Queue writable={writable} /> : null}
      {may('setup.manage') ? <TestList writable={writable} /> : null}
    </>
  );
}

type QueueStatus = 'requested' | 'unverified' | 'done';

function Queue({ writable }: { writable: boolean }) {
  const [status, setStatus] = useState<QueueStatus>('requested');
  const [kind, setKind] = useState<'' | TestKind>('');
  const key = `${status}&${kind}`;
  const queue = useLoad(
    async () => ({
      key,
      rows: await api<QueuedOrder[]>(
        `${CLN}/orders?status=${status}${kind ? `&kind=${kind}` : ''}`,
      ),
    }),
    key,
    CLINIC_ERRORS,
  );
  const [open, setOpen] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<QueuedOrder | null>(null);
  const [label, setLabel] = useState<QueuedOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = queue.data?.key === key ? queue.data.rows : null;

  async function sample(o: QueuedOrder) {
    setBusy(true);
    setError(null);
    try {
      const { sampleNo } = await api<{ sampleNo: number }>(`${CLN}/orders/${o.id}/sample`, {
        method: 'POST',
      });
      // Offered at once: the tube is in the technician's hand.
      setLabel({ ...o, sampleNo });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    queue.reload();
    setBusy(false);
  }

  const button = (text: string, onClick: () => void, tone = 'ghost') => (
    <button
      type="button"
      className={`t-btn t-btn-${tone} t-btn-sm`}
      disabled={busy}
      onClick={onClick}
    >
      {text}
    </button>
  );

  return (
    <>
      <div className="t-row" style={{ flexWrap: 'wrap' }}>
        <SelectField
          label={tr('الطلبات')}
          value={status}
          onChange={(e) => setStatus(e.target.value as QueueStatus)}
        >
          <option value="requested">{tr('بانتظار النتيجة')}</option>
          <option value="unverified">{tr('بانتظار الاعتماد')}</option>
          <option value="done">{tr('النتائج المسجلة')}</option>
        </SelectField>
        <SelectField
          label={tr('القسم')}
          value={kind}
          onChange={(e) => setKind(e.target.value as '' | TestKind)}
        >
          <option value="">{tr('الكل')}</option>
          {Object.entries(KIND)
            .filter(([k]) => k !== 'service')
            .map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
        </SelectField>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {!rows ? (
        <Pending error={queue.error} retry={queue.reload} />
      ) : (
        <section className="t-panel">
          {rows.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الفحص')}</th>
                    <th>{tr('المريض')}</th>
                    <th>{tr('الطبيب')}</th>
                    <th>{tr('العينة')}</th>
                    <th>{tr('منذ')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o) => (
                    <tr key={o.id}>
                      <td data-label={tr('الفحص')} className="c-title">
                        {o.name} <span className="t-muted">{tr(KIND[o.kind])}</span>{' '}
                        <ResultBadges order={o} />
                      </td>
                      <td data-label={tr('المريض')}>
                        {o.patient} <span className="t-muted">{o.fileNo}</span>
                        {o.inpatient ? (
                          <>
                            {' '}
                            <span className="t-badge is-info">{tr('منوّم')}</span>{' '}
                            <span className="t-muted">{o.bed}</span>
                          </>
                        ) : null}
                      </td>
                      <td data-label={tr('الطبيب')}>{o.doctor}</td>
                      <td data-label={tr('العينة')}>
                        {o.sampleNo !== null ? (
                          <bdi>{o.sampleNo}</bdi>
                        ) : o.sampleRejected ? (
                          <span className="t-badge is-bad">
                            {tr('عينة مرفوضة: {reason}', { reason: o.sampleRejected })}
                          </span>
                        ) : null}
                      </td>
                      <td data-label={tr('منذ')}>{formatDateTime(o.requestedAt)}</td>
                      <td>
                        <div className="t-row" style={{ flexWrap: 'wrap' }}>
                          {writable && o.status === 'requested' && o.kind === 'lab' ? (
                            o.sampleNo === null ? (
                              button(tr('تسجيل سحب العينة'), () => void sample(o), 'secondary')
                            ) : (
                              <>
                                {button(tr('ملصق العينة'), () => setLabel(o))}
                                {button(tr('رفض العينة'), () => setRejecting(o))}
                              </>
                            )
                          ) : null}
                          {button(
                            o.status === 'done' ? tr('عرض وتعديل') : tr('إدخال النتيجة'),
                            () => setOpen(o.id),
                            'secondary',
                          )}
                          {o.verifiedAt ? button(tr('طباعة التقرير'), () => setReport(o.id)) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد طلبات')} icon="info" />
          )}
        </section>
      )}
      {open ? (
        <ResultDialog
          orderId={open}
          onClose={() => {
            setOpen(null);
            // Files may have been added without saving.
            queue.reload();
          }}
          onSaved={() => {
            setOpen(null);
            queue.reload();
          }}
        />
      ) : null}
      {report ? <ReportDialog orderId={report} onClose={() => setReport(null)} /> : null}
      {label ? <LabelDialog order={label} onClose={() => setLabel(null)} /> : null}
      {rejecting ? (
        <RejectDialog
          order={rejecting}
          onClose={() => setRejecting(null)}
          onSaved={() => {
            setRejecting(null);
            queue.reload();
          }}
        />
      ) : null}
    </>
  );
}

function LabelDialog({ order, onClose }: { order: QueuedOrder; onClose: () => void }) {
  return (
    <Dialog
      title={tr('عينة رقم {n}', { n: order.sampleNo! })}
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
        {order.patient} · {order.fileNo} · {order.name}
      </p>
      <SampleLabelPaper
        sampleNo={order.sampleNo!}
        patient={order.patient}
        fileNo={order.fileNo}
        test={order.name}
      />
    </Dialog>
  );
}

function RejectDialog({
  order,
  onClose,
  onSaved,
}: {
  order: QueuedOrder;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/orders/${order.id}/reject-sample`, {
        method: 'POST',
        body: { reason: reason.trim() },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('رفض العينة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !reason.trim()}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('سبب الرفض')}
        hint={tr('مثل: عينة متجلطة أو متحللة أو غير كافية')}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}

function TestList({ writable }: { writable: boolean }) {
  const tests = useLoad(() => api<ClinicTest[]>(`${CLN}/tests`), '', CLINIC_ERRORS);
  const [open, setOpen] = useState<ClinicTest | 'new' | 'service' | null>(null);
  const [items, setItems] = useState<ClinicTest | null>(null);
  return (
    <section className="t-panel" aria-labelledby="h-tests">
      <div className="t-panel-h">
        <h2 id="h-tests">{tr('الفحوص والخدمات العلاجية وأسعارها')}</h2>
        {writable ? (
          <div className="t-row t-push" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setOpen('new')}>
              {tr('فحص جديد')}
            </button>
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setOpen('service')}>
              {tr('خدمة علاجية جديدة')}
            </button>
          </div>
        ) : null}
      </div>
      {!tests.data ? (
        <Pending error={tests.error} retry={tests.reload} />
      ) : tests.data.length ? (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('الاسم')}</th>
                <th>{tr('النوع')}</th>
                <th>{tr('السعر')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {tests.data.map((t) => (
                <tr key={t.id}>
                  <td data-label={tr('الاسم')} className="c-title">
                    {t.name}
                    {t.isActive ? null : <span className="t-badge is-bad">{tr('موقوف')}</span>}
                  </td>
                  <td data-label={tr('النوع')}>{tr(KIND[t.kind])}</td>
                  <td data-label={tr('السعر')}>{formatAmount(t.price, 2)}</td>
                  <td>
                    {writable ? (
                      <div className="t-row">
                        <button
                          type="button"
                          className="t-btn t-btn-ghost"
                          onClick={() => setOpen(t)}
                        >
                          {tr('تعديل')}
                        </button>
                        {t.kind === 'lab' ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setItems(t)}
                          >
                            {tr('البنود والمعدلات ({n})', { n: t.items })}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={tr('أضف التحاليل وأنواع الأشعة التي تُجريها')} icon="info" />
      )}
      {items ? (
        <TestItemsDialog
          test={items}
          onClose={() => setItems(null)}
          onSaved={() => {
            setItems(null);
            tests.reload();
          }}
        />
      ) : null}
      {open ? (
        <TestDialog
          test={typeof open === 'string' ? undefined : open}
          service={open === 'service' || (typeof open !== 'string' && open.kind === 'service')}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            tests.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function TestDialog({
  test,
  service,
  onClose,
  onSaved,
}: {
  test?: ClinicTest;
  service: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(test?.name ?? '');
  const [kind, setKind] = useState<TestKind>(test?.kind ?? (service ? 'service' : 'lab'));
  const [price, setPrice] = useState(test?.price ?? '');
  const [active, setActive] = useState(test?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const priceOk = /^\d{1,12}(\.\d{1,3})?$/.test(price);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(test ? `${CLN}/tests/${test.id}` : `${CLN}/tests`, {
        method: test ? 'PATCH' : 'POST',
        body: { name: name.trim(), kind, price, ...(test ? { isActive: active } : {}) },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={
        service
          ? test
            ? tr('تعديل خدمة علاجية')
            : tr('خدمة علاجية جديدة')
          : test
            ? tr('تعديل فحص')
            : tr('فحص جديد')
      }
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !name.trim() || !priceOk}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={service ? tr('اسم الخدمة') : tr('اسم الفحص')}
        maxLength={160}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {service ? null : (
        <SelectField
          label={tr('النوع')}
          value={kind}
          onChange={(e) => setKind(e.target.value as TestKind)}
        >
          {Object.entries(KIND)
            .filter(([k]) => k !== 'service')
            .map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
        </SelectField>
      )}
      <Field
        label={tr('السعر')}
        hint={tr('شامل الضريبة')}
        inputMode="decimal"
        dir="ltr"
        value={price}
        onChange={(e) => setPrice(latin(e.target.value))}
      />
      {test ? (
        <label className="t-check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {tr('سارية')}
        </label>
      ) : null}
    </Dialog>
  );
}
