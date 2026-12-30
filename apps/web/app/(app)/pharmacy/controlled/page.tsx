'use client';

import { useState } from 'react';
import { PHARM, shortQty } from '../../../../components/pharmacy/data';
import {
  EMPTY_RX,
  RxFields,
  rxBody,
  rxComplete,
  type Rx,
} from '../../../../components/pharmacy/rx-fields';
import { errorText, grid, Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { PHARMACY_ERRORS } from '../../../../lib/messages/pharmacy';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Drug {
  itemId: string;
  name: string;
  unit: string;
  ingredient: string;
  qty: string;
}

interface Row {
  id: string;
  date: string;
  kind: string;
  number: string | null;
  warehouse: string;
  lotCode: string | null;
  party: string | null;
  qtyIn: string | null;
  qtyOut: string | null;
  balance: string;
  invoiceId: string | null;
  rxNumber: string | null;
  doctor: string | null;
  recipientName: string | null;
  recipientId: string | null;
  missing: boolean;
  history:
    | {
        at: string;
        rxNumber?: string;
        doctor?: string;
        recipientName?: string;
        recipientId?: string;
      }[]
    | null;
}

interface Register {
  name: string;
  unit: string;
  opening: string;
  closing: string;
  rows: Row[];
}

const KINDS: Record<string, string> = {
  opening: 'رصيد افتتاحي',
  purchase_receipt: 'وارد شراء',
  sale_issue: 'صرف بالبيع',
  return_in: 'مرتجع من عميل',
  return_out: 'مرتجع إلى مورد',
  transfer_out: 'تحويل صادر',
  transfer_in: 'تحويل وارد',
  adjustment_in: 'تسوية بالزيادة',
  adjustment_out: 'تسوية بالعجز',
  internal_use: 'استخدام داخلي',
  cost_adjustment: 'تعديل تكلفة',
  production_out: 'صرف للإنتاج',
  production_return: 'رد من الإنتاج',
  production_in: 'إنتاج',
  production_undo: 'إلغاء إنتاج',
};

const today = () => new Date().toLocaleDateString('en-CA');
const monthStart = () => `${today().slice(0, 8)}01`;

export default function ControlledPage() {
  const { access } = useSession();
  // A branch pharmacist too: the server keeps each to their own branches.
  const canEdit = can(access, 'pharmacy.register.manage') && access.subscription.writable;
  const drugs = useLoad(() => api<Drug[]>(`${PHARM}/controlled`), '', PHARMACY_ERRORS);
  const [picked, setPicked] = useState('');
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [editing, setEditing] = useState<Row | null>(null);
  const itemId = picked || drugs.data?.[0]?.itemId || '';
  const register = useLoad(
    () =>
      itemId && from && to
        ? api<Register>(`${PHARM}/controlled/register?${new URLSearchParams({ itemId, from, to })}`)
        : Promise.resolve(null),
    `${itemId} ${from} ${to}`,
    PHARMACY_ERRORS,
  );
  const r = register.data;
  const missing = r?.rows.filter((x) => x.missing).length ?? 0;

  return (
    <>
      <div className="t-ph">
        <h1>{tr('سجل الأدوية المراقبة')}</h1>
        {r ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            onClick={() => window.print()}
          >
            {tr('طباعة')}
          </button>
        ) : null}
      </div>
      {!drugs.data ? (
        <Pending error={drugs.error} retry={drugs.reload} />
      ) : !drugs.data.length ? (
        <Empty title={tr('لا يوجد دواء مراقب بعد')}>
          {tr('علّم «دواء مراقب» في بيانات الدواء من شاشة الأدوية.')}
        </Empty>
      ) : (
        <>
          <div style={grid}>
            <SelectField
              label={tr('الدواء')}
              value={itemId}
              onChange={(e) => setPicked(e.target.value)}
            >
              {drugs.data.map((d) => (
                <option key={d.itemId} value={d.itemId}>
                  {d.name} ({tr('الرصيد الحالي')}: {shortQty(d.qty)})
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('من تاريخ')}
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <Field
              label={tr('إلى تاريخ')}
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          {!r ? (
            <Pending error={register.error} retry={register.reload} />
          ) : (
            <section className="t-panel">
              <p>
                <b>{r.name}</b> · {tr('الوحدة')}: {r.unit} · {tr('رصيد أول المدة')}:{' '}
                <span className="t-num">{shortQty(r.opening)}</span> · {tr('رصيد آخر المدة')}:{' '}
                <span className="t-num">{shortQty(r.closing)}</span>
              </p>
              {missing ? (
                <Alert
                  tone="warn"
                  title={tr('يوجد {n} صرف بدون بيانات الوصفة. استكملها.', { n: missing })}
                />
              ) : null}
              {r.rows.length ? (
                <div className="t-tablewrap">
                  <table className="t-table t-cardlist">
                    <thead>
                      <tr>
                        <th>{tr('التاريخ')}</th>
                        <th>{tr('الحركة')}</th>
                        <th>{tr('المستند')}</th>
                        <th>{tr('وارد')}</th>
                        <th>{tr('منصرف')}</th>
                        <th>{tr('الرصيد')}</th>
                        <th>{tr('التشغيلة')}</th>
                        <th>{tr('الوصفة والطبيب')}</th>
                        <th>{tr('المستلم')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.rows.map((x) => (
                        <tr key={x.id}>
                          <td data-label={tr('التاريخ')} className="t-num">
                            {formatDate(x.date)}
                          </td>
                          <td data-label={tr('الحركة')} className="c-title">
                            {tr(KINDS[x.kind] ?? x.kind)}
                            <div className="t-muted">{x.warehouse}</div>
                          </td>
                          <td data-label={tr('المستند')}>
                            <bdi>{x.number ?? '—'}</bdi>
                            {x.party ? <div className="t-muted">{x.party}</div> : null}
                          </td>
                          <td data-label={tr('وارد')} className="t-num">
                            {x.qtyIn ? shortQty(x.qtyIn) : ''}
                          </td>
                          <td data-label={tr('منصرف')} className="t-num">
                            {x.qtyOut ? shortQty(x.qtyOut) : ''}
                          </td>
                          <td data-label={tr('الرصيد')} className="t-num">
                            {shortQty(x.balance)}
                          </td>
                          <td data-label={tr('التشغيلة')} dir="ltr">
                            {x.lotCode}
                          </td>
                          <td data-label={tr('الوصفة والطبيب')}>
                            {[x.rxNumber, x.doctor].filter(Boolean).join(' · ')}
                          </td>
                          <td data-label={tr('المستلم')}>
                            {x.recipientName}
                            {x.recipientId ? <div className="t-num">{x.recipientId}</div> : null}
                            {x.history?.length ? (
                              <details>
                                <summary>{tr('معدّل {n}', { n: x.history.length })}</summary>
                                {x.history.map((h) => (
                                  <div key={h.at} className="t-muted">
                                    <bdi>{formatDate(h.at.slice(0, 10))}</bdi>: {tr('كان')}{' '}
                                    {[h.rxNumber, h.doctor, h.recipientName, h.recipientId]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </div>
                                ))}
                              </details>
                            ) : null}
                            {x.missing ? (
                              <span className="t-badge is-bad">{tr('بيانات ناقصة')}</span>
                            ) : null}
                            {canEdit && x.invoiceId && x.kind === 'sale_issue' ? (
                              <button
                                type="button"
                                className="t-btn t-btn-ghost t-btn-sm"
                                onClick={() => setEditing(x)}
                              >
                                {x.missing ? tr('استكمال') : tr('تعديل')}
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title={tr('لا توجد حركة في هذه الفترة')} />
              )}
            </section>
          )}
        </>
      )}
      {editing ? (
        <RecordDialog
          row={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            register.reload();
          }}
        />
      ) : null}
    </>
  );
}

function RecordDialog({
  row,
  onClose,
  onSaved,
}: {
  row: Row;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [rx, setRx] = useState<Rx>({
    ...EMPTY_RX,
    rxNumber: row.rxNumber ?? '',
    doctor: row.doctor ?? '',
    recipientName: row.recipientName ?? '',
    recipientId: row.recipientId ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${PHARM}/controlled/records/${row.invoiceId}`, {
        method: 'PUT',
        body: rxBody(rx),
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, PHARMACY_ERRORS));
      setBusy(false);
    }
  }
  return (
    <Dialog
      wide
      title={tr('بيانات الصرف {number}', { number: row.number ?? '' })}
      onClose={onClose}
      footer={
        <button
          type="button"
          className="t-btn t-btn-primary"
          disabled={busy || !rxComplete(rx)}
          onClick={() => void save()}
        >
          {tr('حفظ')}
        </button>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <RxFields value={rx} onChange={setRx} required />
    </Dialog>
  );
}
