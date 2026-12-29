'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { currencyLabel, formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Attachments } from '../attachments/attachments';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid, Pending, StatusBadge, useLoad } from '../purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../ui';
import { ApprovalPaper } from './approval-paper';
import {
  CLN,
  useClinicAccess,
  type Approval,
  type ApprovalDraft,
  type ApprovalRow,
  type ApprovalSource,
  type ApprovalStatus,
  type Insurer,
} from './data';

export const APPROVAL_STATUS: Record<ApprovalStatus, { text: string; tone: string }> = {
  requested: { text: 'بانتظار الرد', tone: 'is-warn' },
  approved: { text: 'موافق عليه', tone: 'is-ok' },
  partial: { text: 'موافقة جزئية', tone: 'is-info' },
  rejected: { text: 'مرفوض', tone: 'is-bad' },
  cancelled: { text: 'ملغى', tone: '' },
};
const DECISION = { pending: 'بانتظار الرد', approved: 'موافق عليه', rejected: 'مرفوض' } as const;

function Rows({ rows, open }: { rows: ApprovalRow[]; open: (id: string) => void }) {
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('الطلب')}</th>
            <th>{tr('المريض')}</th>
            <th>{tr('شركة التأمين')}</th>
            <th>{tr('البنود')}</th>
            <th>{tr('الحالة')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td data-label={tr('الطلب')} className="c-title">
                <bdi>{r.number}</bdi>
                <span className="t-muted"> {formatDate(r.requestedAt.slice(0, 10))}</span>
              </td>
              <td data-label={tr('المريض')}>
                {r.patient} <span className="t-muted">{r.fileNo}</span>
              </td>
              <td data-label={tr('شركة التأمين')}>{r.insurer}</td>
              <td data-label={tr('البنود')}>
                <bdi>
                  {r.approvedLines}/{r.lines}
                </bdi>
              </td>
              <td data-label={tr('الحالة')}>
                <StatusBadge status={r.status} of={APPROVAL_STATUS} />
                {r.waitingHours !== null ? (
                  <span className="t-muted">
                    {' '}
                    {r.waitingHours
                      ? tr('منذ {n} ساعة', { n: r.waitingHours })
                      : tr('منذ أقل من ساعة')}
                  </span>
                ) : null}
                {r.expired ? <span className="t-badge is-bad">{tr('انتهت صلاحيتها')}</span> : null}
                {r.expiring ? (
                  <span className="t-badge is-warn">{tr('تنتهي صلاحيتها قريبًا')}</span>
                ) : null}
              </td>
              <td>
                <button type="button" className="t-btn t-btn-ghost" onClick={() => open(r.id)}>
                  {tr('فتح')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The requests of one visit or stay, and a new one. Nothing from a server without them. */
export function ApprovalPanel({
  source,
  onOpen,
}: {
  source: ApprovalSource;
  /** A dialog with its own paper is open: the page puts its paper away. */
  onOpen?: (open: boolean) => void;
}) {
  const { may, writable } = useClinicAccess();
  const query = new URLSearchParams(source as Record<string, string>).toString();
  const rows = useLoad(() => api<ApprovalRow[]>(`${CLN}/approvals?${query}`), query, CLINIC_ERRORS);
  const [shown, setShown] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const show = (id: string | null) => {
    setShown(id);
    onOpen?.(id !== null);
  };
  if (!Array.isArray(rows.data)) return null;
  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2>{tr('الموافقات المسبقة')}</h2>
        {writable && may('records.write') && may('records.view') ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            onClick={() => setAsking(true)}
          >
            {tr('طلب موافقة')}
          </button>
        ) : null}
      </div>
      {rows.data.length ? <Rows rows={rows.data} open={show} /> : null}
      {asking ? (
        <RequestDialog
          source={source}
          onClose={() => setAsking(false)}
          onSaved={(id) => {
            setAsking(false);
            rows.reload();
            show(id);
          }}
        />
      ) : null}
      {shown ? (
        <ApprovalDialog id={shown} onClose={() => show(null)} onChanged={rows.reload} />
      ) : null}
    </section>
  );
}

const refOf = (l: ApprovalDraft['lines'][number]) =>
  l.orderId
    ? { orderId: l.orderId }
    : l.operationId
      ? { operationId: l.operationId }
      : { kind: l.kind! };

function RequestDialog({
  source,
  onClose,
  onSaved,
}: {
  source: ApprovalSource;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const query = new URLSearchParams(source as Record<string, string>).toString();
  const draft = useLoad(
    () => api<ApprovalDraft>(`${CLN}/approvals/draft?${query}`),
    query,
    CLINIC_ERRORS,
  );
  const [picked, setPicked] = useState<Record<number, boolean>>({});
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lines = draft.data?.lines ?? [];
  const chosen = lines.filter((l, i) => l.covered && (picked[i] ?? l.needsApproval));
  const words = note ?? draft.data?.note ?? '';

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const made = await api<{ id: string }>(`${CLN}/approvals`, {
        method: 'POST',
        body: {
          ...source,
          lines: chosen.map(refOf),
          ...(words.trim() ? { note: words.trim() } : {}),
        },
      });
      onSaved(made.id);
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={tr('طلب موافقة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !chosen.length}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!draft.data ? (
        <Pending error={draft.error} retry={draft.reload} />
      ) : (
        <>
          <p className="t-muted">{draft.data.insurer}</p>
          {lines.map((l, i) => (
            <label key={i} className="t-check">
              <input
                type="checkbox"
                disabled={!l.covered}
                checked={l.covered && (picked[i] ?? l.needsApproval)}
                onChange={(e) => setPicked({ ...picked, [i]: e.target.checked })}
              />
              <span>
                {l.name} · <bdi>{formatAmount(l.price, 2)}</bdi>
                {l.covered ? '' : ` (${tr('غير مغطى')})`}
              </span>
            </label>
          ))}
          <div className="t-field">
            <label className="t-label" htmlFor="approval-note">
              {tr('المبررات الطبية')}
            </label>
            <textarea
              id="approval-note"
              className="t-input"
              rows={4}
              maxLength={4000}
              value={words}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </>
      )}
    </Dialog>
  );
}

/** One request: read, print, answer by hand or cancel. */
export function ApprovalDialog({
  id,
  onClose,
  onChanged,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const data = useLoad(() => api<Approval>(`${CLN}/approvals/${id}`), id, CLINIC_ERRORS);
  const a = data.data;
  return (
    <Dialog
      wide
      title={a ? tr('طلب موافقة رقم {n}', { n: a.number }) : tr('طلب موافقة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          {a?.medical ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
              {tr('طباعة')}
            </button>
          ) : null}
        </>
      }
    >
      {!a ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <Body
          key={`${a.status}:${a.repliedAt ?? ''}`}
          a={a}
          changed={() => {
            data.reload();
            onChanged();
          }}
        />
      )}
      {a?.medical ? <ApprovalPaper approval={a} /> : null}
    </Dialog>
  );
}

function Body({ a, changed }: { a: Approval; changed: () => void }) {
  const { access, may, writable } = useClinicAccess();
  const open = writable && a.status !== 'cancelled' && !a.used;
  const answers = open && may('billing.collect');
  const [editing, setEditing] = useState(a.status === 'requested');
  const [decisions, setDecisions] = useState<Record<string, string>>(
    Object.fromEntries(
      a.lines.map((l) => [l.id, l.decision === 'rejected' ? l.decision : 'approved']),
    ),
  );
  const [approvalNo, setApprovalNo] = useState(a.approvalNo ?? '');
  const [amount, setAmount] = useState(a.approvedAmount ?? '');
  const [from, setFrom] = useState(a.validFrom ?? '');
  const [to, setTo] = useState(a.validTo ?? '');
  const [note, setNote] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsNo = a.lines.some((l) => decisions[l.id] === 'approved');
  const amountOk = !amount || /^\d{1,12}(\.\d{1,3})?$/.test(amount);
  const money = (v: string) =>
    `${formatAmount(v, 2)} ${currencyLabel(access.company.baseCurrency)}`;

  async function send(path: string, body?: object) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/approvals/${a.id}/${path}`, { method: 'POST', body });
      changed();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <>
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>
        <b>{a.patient}</b> <span className="t-muted">{a.fileNo}</span> · {a.insurer}
        {a.memberNo ? (
          <>
            {' '}
            · <bdi>{a.memberNo}</bdi>
          </>
        ) : null}
      </p>
      <p>
        <StatusBadge status={a.status} of={APPROVAL_STATUS} />{' '}
        {a.approvalNo ? (
          <>
            {tr('رقم الموافقة')}: <bdi>{a.approvalNo}</bdi>
          </>
        ) : null}
        {a.approvedAmount ? ` · ${tr('المبلغ الموافق عليه')}: ${money(a.approvedAmount)}` : ''}
        {a.validTo ? ` · ${tr('صالحة حتى')}: ${formatDate(a.validTo)}` : ''}
      </p>
      {a.used ? (
        <Alert tone="info" title={tr('استُخدمت في مطالبة قائمة، فلا يمكن تعديلها.')} />
      ) : null}
      {a.medical?.note ? <p style={{ whiteSpace: 'pre-wrap' }}>{a.medical.note}</p> : null}
      {a.medical?.replyNote ? <p className="t-muted">{a.medical.replyNote}</p> : null}
      {a.medical?.cancelReason ? <p className="t-muted">{a.medical.cancelReason}</p> : null}
      {a.lines.map((l, i) => (
        <div key={l.id} className="t-row" style={{ flexWrap: 'wrap' }}>
          <span>
            <bdi>{i + 1}</bdi>. {l.name ?? tr('بند')} · <bdi>{money(l.price)}</bdi>
          </span>
          {answers && editing ? (
            <select
              className="t-input t-push"
              style={{ width: 'auto' }}
              aria-label={tr('قرار البند {n}', { n: i + 1 })}
              value={decisions[l.id]}
              onChange={(e) => setDecisions({ ...decisions, [l.id]: e.target.value })}
            >
              <option value="approved">{tr(DECISION.approved)}</option>
              <option value="rejected">{tr(DECISION.rejected)}</option>
            </select>
          ) : (
            <span className="t-muted t-push">{tr(DECISION[l.decision])}</span>
          )}
        </div>
      ))}
      {answers && editing ? (
        <>
          <div style={grid}>
            <Field
              label={tr('رقم الموافقة')}
              dir="ltr"
              maxLength={50}
              value={approvalNo}
              onChange={(e) => setApprovalNo(latin(e.target.value))}
            />
            <Field
              label={tr('المبلغ الموافق عليه (اختياري)')}
              dir="ltr"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(latin(e.target.value))}
            />
            <Field
              label={tr('صالحة من (اختياري)')}
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <Field
              label={tr('صالحة حتى (اختياري)')}
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          <Field
            label={tr('ملاحظة الرد (اختياري)')}
            maxLength={1000}
            value={note ?? a.medical?.replyNote ?? ''}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !amountOk || (needsNo && !approvalNo.trim())}
            onClick={() =>
              void send('reply', {
                approvalNo: approvalNo.trim() || null,
                lines: a.lines.map((l) => ({ id: l.id, decision: decisions[l.id] })),
                approvedAmount: amount || null,
                validFrom: from || null,
                validTo: to || null,
                ...(note === null ? {} : { note: note.trim() || null }),
              })
            }
          >
            {tr('حفظ الرد')}
          </button>
        </>
      ) : null}
      <div className="t-row" style={{ flexWrap: 'wrap' }}>
        {answers && !editing ? (
          <button type="button" className="t-btn t-btn-ghost" onClick={() => setEditing(true)}>
            {tr('تصحيح الرد')}
          </button>
        ) : null}
        {open && !a.sentAt && (may('billing.collect') || may('records.write')) ? (
          <button
            type="button"
            className="t-btn t-btn-ghost"
            disabled={busy}
            onClick={() => void send('sent')}
          >
            {tr('تسجيل إرسال الطلب')}
          </button>
        ) : null}
        {open && reason === null && (may('billing.collect') || may('records.write')) ? (
          <button type="button" className="t-btn t-btn-ghost" onClick={() => setReason('')}>
            {tr('إلغاء الطلب')}
          </button>
        ) : null}
      </div>
      {a.sentAt ? (
        <p className="t-muted">
          {tr('أُرسل الطلب في')} {formatDate(a.sentAt.slice(0, 10))}
        </p>
      ) : null}
      {reason !== null ? (
        <>
          <Field
            label={tr('سبب الإلغاء')}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy || !reason.trim()}
            onClick={() => void send('cancel', { reason: reason.trim() })}
          >
            {tr('تأكيد الإلغاء')}
          </button>
        </>
      ) : null}
      {may('records.view') ? (
        <Attachments
          kind="clinic-approvals"
          id={a.id}
          canWrite={writable && may('billing.collect') && a.status !== 'cancelled'}
        />
      ) : null}
    </>
  );
}

/** Every request, waiting ones first. */
export function ApprovalList({ insurers }: { insurers: Insurer[] }) {
  const [status, setStatus] = useState('');
  const [insurerId, setInsurerId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const query = new URLSearchParams(
    Object.entries({ status, insurerId, from, to }).filter(([, v]) => v),
  ).toString();
  const list = useLoad(
    async () => ({ query, rows: await api<ApprovalRow[]>(`${CLN}/approvals?${query}`) }),
    query,
    CLINIC_ERRORS,
  );
  const rows = list.data?.query === query ? list.data.rows : null;
  return (
    <section className="t-panel" aria-label={tr('الموافقات المسبقة')}>
      <div className="t-panel-b" style={grid}>
        <SelectField
          label={tr('الحالة')}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{tr('كل الحالات')}</option>
          {Object.entries(APPROVAL_STATUS).map(([k, s]) => (
            <option key={k} value={k}>
              {tr(s.text)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('شركة التأمين')}
          value={insurerId}
          onChange={(e) => setInsurerId(e.target.value)}
        >
          <option value="">{tr('كل الشركات')}</option>
          {insurers.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('من')}
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <Field label={tr('إلى')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : !rows.length ? (
        <Empty title={tr('لا توجد طلبات موافقة')} icon="info" />
      ) : (
        <Rows rows={rows} open={setShown} />
      )}
      {shown ? (
        <ApprovalDialog id={shown} onClose={() => setShown(null)} onChanged={list.reload} />
      ) : null}
    </section>
  );
}
