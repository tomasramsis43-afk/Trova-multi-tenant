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
import { latin } from '../../../../components/inventory/common';
import {
  DialogButtons,
  errorText,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount } from '../../../../lib/format';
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

function Queue({ writable }: { writable: boolean }) {
  const [status, setStatus] = useState<'requested' | 'done'>('requested');
  const queue = useLoad(
    async () => ({ status, rows: await api<QueuedOrder[]>(`${CLN}/orders?status=${status}`) }),
    status,
    CLINIC_ERRORS,
  );
  const [open, setOpen] = useState<QueuedOrder | null>(null);
  const rows = queue.data?.status === status ? queue.data.rows : null;

  return (
    <>
      <SelectField
        label={tr('الطلبات')}
        value={status}
        onChange={(e) => setStatus(e.target.value as typeof status)}
      >
        <option value="requested">{tr('في انتظار النتيجة')}</option>
        <option value="done">{tr('ظهرت نتيجتها')}</option>
      </SelectField>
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
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o) => (
                    <tr key={o.id}>
                      <td data-label={tr('الفحص')} className="c-title">
                        {o.name} <span className="t-muted">{tr(KIND[o.kind])}</span>
                      </td>
                      <td data-label={tr('المريض')}>
                        {o.patient} <span className="t-muted">{o.fileNo}</span>
                      </td>
                      <td data-label={tr('الطبيب')}>{o.doctor}</td>
                      <td>
                        {writable ? (
                          <button
                            type="button"
                            className="t-btn t-btn-secondary"
                            onClick={() => setOpen(o)}
                          >
                            {o.status === 'done' ? tr('تعديل') : tr('اكتب النتيجة')}
                          </button>
                        ) : null}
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
          order={open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            queue.reload();
          }}
        />
      ) : null}
    </>
  );
}

function ResultDialog({
  order,
  onClose,
  onSaved,
}: {
  order: QueuedOrder;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [result, setResult] = useState(order.result ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/orders/${order.id}/result`, {
        method: 'POST',
        body: { result: result.trim() },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={`${order.name} · ${order.patient}`}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !result.trim()}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div className="t-field">
        <label className="t-label" htmlFor="result">
          {tr('النتيجة')}
        </label>
        <textarea
          id="result"
          className="t-input"
          rows={8}
          maxLength={4000}
          value={result}
          onChange={(e) => setResult(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

function TestList({ writable }: { writable: boolean }) {
  const tests = useLoad(() => api<ClinicTest[]>(`${CLN}/tests`), '', CLINIC_ERRORS);
  const [open, setOpen] = useState<ClinicTest | 'new' | null>(null);
  return (
    <section className="t-panel" aria-labelledby="h-tests">
      <div className="t-panel-h">
        <h2 id="h-tests">{tr('قائمة الفحوص وأسعارها')}</h2>
        {writable ? (
          <button type="button" className="t-btn t-btn-ghost t-push" onClick={() => setOpen('new')}>
            {tr('فحص جديد')}
          </button>
        ) : null}
      </div>
      {!tests.data ? (
        <Pending error={tests.error} retry={tests.reload} />
      ) : tests.data.length ? (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('الفحص')}</th>
                <th>{tr('النوع')}</th>
                <th>{tr('السعر')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {tests.data.map((t) => (
                <tr key={t.id}>
                  <td data-label={tr('الفحص')} className="c-title">
                    {t.name}
                    {t.isActive ? null : <span className="t-badge is-bad">{tr('موقوف')}</span>}
                  </td>
                  <td data-label={tr('النوع')}>{tr(KIND[t.kind])}</td>
                  <td data-label={tr('السعر')}>{formatAmount(t.price, 2)}</td>
                  <td>
                    {writable ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost"
                        onClick={() => setOpen(t)}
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
        <Empty title={tr('أضف التحاليل وأنواع الأشعة التي تُجريها')} icon="info" />
      )}
      {open ? (
        <TestDialog
          test={open === 'new' ? undefined : open}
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
  onClose,
  onSaved,
}: {
  test?: ClinicTest;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(test?.name ?? '');
  const [kind, setKind] = useState<TestKind>(test?.kind ?? 'lab');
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
      title={test ? tr('تعديل فحص') : tr('فحص جديد')}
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
        label={tr('اسم الفحص')}
        maxLength={160}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <SelectField
        label={tr('النوع')}
        value={kind}
        onChange={(e) => setKind(e.target.value as TestKind)}
      >
        {Object.entries(KIND).map(([k, v]) => (
          <option key={k} value={k}>
            {tr(v)}
          </option>
        ))}
      </SelectField>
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
