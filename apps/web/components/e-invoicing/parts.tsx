'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import type { Problem } from '../../lib/messages/e-invoicing';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { ConfirmDialog, Messages, useAction, useLoad } from '../sales/common';
import { Alert, Empty, Loading } from '../ui';
import { canRetry, E_STATUS, type EInvoiceStatus, type TaxSystem } from './data';
import { downloadFile, EStatusBadge, Problems } from './panel';
import { tr } from '../../lib/i18n';

interface DocRow {
  id: string;
  invoiceId: string | null;
  creditNoteId: string | null;
  advanceId?: string | null;
  advanceReleaseId?: string | null;
  receiptId?: string | null;
  number: string | null;
  status: EInvoiceStatus;
  problems: Problem[];
  createdAt: string;
}
interface CallRow {
  id: string;
  operation: string;
  reference: string | null;
  httpStatus: number | null;
  outcome: 'ok' | 'refused' | 'unavailable';
  durationMs: number;
  at: string;
}

const OPERATION: Record<string, string> = {
  compliance_certificate: 'طلب شهادة الفحص',
  compliance_check: 'فحص مستند تجريبي',
  production_certificate: 'طلب شهادة الإصدار',
  clear: 'اعتماد فاتورة ضريبية',
  report: 'إبلاغ عن فاتورة',
  sign_in: 'تسجيل الدخول',
  submit: 'إرسال مستند',
  find: 'البحث عن مستند أُرسل',
  result: 'السؤال عن النتيجة',
  reasons: 'طلب أسباب الرفض',
};
const OUTCOME = {
  ok: { text: 'تم', tone: 'is-ok' },
  refused: { text: 'رُفض', tone: 'is-bad' },
  unavailable: { text: 'لا استجابة', tone: 'is-warn' },
};

export const stack = { display: 'grid', gap: 12 } as const;

/** Whether documents go to the authority, and the button that changes it. */
export function SwitchPanel({
  system,
  enabled,
  allowed,
  onChanged,
  children,
}: {
  system: TaxSystem;
  enabled: boolean;
  allowed: boolean;
  onChanged: () => void;
  children: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const { busy, error, notice, run } = useAction();

  async function turn(on: boolean) {
    const ok = await run(async () => {
      await api(`${system.base}/switch`, {
        method: 'PUT',
        body: { enabled: on, acknowledged: !on },
      });
      return on ? tr('بدأ الإرسال. كل فاتورة تُرحَّل من الآن تُرسل تلقائيًا.') : tr('توقف الإرسال.');
    });
    setAsking(false);
    if (ok) onChanged();
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>{tr('الإرسال إلى {system}', { system: tr(system.name) })}</b>
        <span className={`t-badge ${enabled ? 'is-ok' : 'is-bad'}`}>
          {enabled ? tr('يعمل') : tr('متوقف')}
        </span>
        {allowed ? (
          <button
            type="button"
            className={`t-btn t-push ${enabled ? 't-btn-danger-quiet' : 't-btn-primary'}`}
            disabled={busy}
            onClick={() => setAsking(true)}
          >
            {enabled ? tr('إيقاف الإرسال') : tr('تشغيل الإرسال')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b" style={stack}>
        <Messages error={error} notice={notice} />
        {children}
        {enabled ? null : (
          <Alert
            tone="warn"
            title={tr('الفواتير لا تُرسل إلى {system}', { system: tr(system.short) })}
          >
            {tr(
              'إن كانت شركتك ملزمة بالربط، فالفواتير الصادرة أثناء الإيقاف مخالفة وقد تعرضها للغرامة. الفواتير التي تُرحَّل أثناء الإيقاف لا تُرسل لاحقًا.',
            )}
          </Alert>
        )}
      </div>
      {asking ? (
        <ConfirmDialog
          title={enabled ? tr('إيقاف الإرسال') : tr('تشغيل الإرسال')}
          confirm={enabled ? tr('أعلم ذلك، أوقف الإرسال') : tr('تشغيل')}
          danger={enabled}
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => void turn(!enabled)}
        >
          {enabled
            ? tr(
                'لن تصل الفواتير الجديدة إلى {system}، ولن تُرسل لاحقًا. إن كانت شركتك ملزمة بالربط فقد تتعرض للغرامة. يُسجَّل هذا الإجراء باسمك.',
                { system: tr(system.short) },
              )
            : tr(
                'كل فاتورة أو إشعار يُرحَّل بعد التشغيل يُرسل إلى {system} تلقائيًا، ولا يمكن سحبه بعد قبوله.',
                { system: tr(system.short) },
              )}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

/** The number, leading to where the document can be seen. */
function DocumentName({ doc: d }: { doc: DocRow }) {
  const href = d.invoiceId
    ? `/sales/invoices/${d.invoiceId}`
    : d.creditNoteId
      ? `/sales/credit-notes/${d.creditNoteId}`
      : d.receiptId
        ? `/sales/receipts/${d.receiptId}`
        : null;
  return (
    <>
      {href ? <Link href={href}>{d.number ?? '—'}</Link> : (d.number ?? '—')}
      {d.advanceId ? <span className="t-sub">{tr('دفعة مقدمة')}</span> : null}
      {d.advanceReleaseId ? <span className="t-sub">{tr('خصم من دفعة مقدمة')}</span> : null}
    </>
  );
}

export function Documents({
  system,
  version,
  counts,
  enabled,
  onChanged,
}: {
  system: TaxSystem;
  version: number;
  counts: Partial<Record<EInvoiceStatus, number>>;
  enabled: boolean;
  onChanged: () => void;
}) {
  const { access } = useSession();
  const [status, setStatus] = useState<EInvoiceStatus | ''>('');
  const list = useLoad(
    () => api<DocRow[]>(`${system.base}/documents${status ? `?status=${status}` : ''}`),
    `${status}:${version}`,
  );
  const { busy, error, notice, run } = useAction();
  const send = enabled && can(access, 'e_invoicing.documents.send');
  const stuck = (counts.blocked ?? 0) + (counts.failed ?? 0);

  async function retry(path: string) {
    const ok = await run(async () => {
      await api(`${system.base}/documents${path}/retry`, { method: 'POST' });
      return tr('سيُعاد الإرسال خلال لحظات.');
    });
    if (ok) onChanged();
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>{tr('المستندات')}</b>
        <select
          className="t-select"
          style={{ width: 'auto' }}
          aria-label={tr('الحالة')}
          value={status}
          onChange={(e) => setStatus(e.target.value as EInvoiceStatus | '')}
        >
          <option value="">{tr('كل الحالات')}</option>
          {system.statuses.map((s) => (
            <option key={s} value={s}>
              {tr(E_STATUS[s].text)}
              {counts[s] ? ` (${counts[s]})` : ''}
            </option>
          ))}
        </select>
        {send && stuck ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            disabled={busy}
            onClick={() => void retry('')}
          >
            {tr('إعادة إرسال المتوقف ({n})', { n: stuck })}
          </button>
        ) : null}
      </div>
      <Messages error={list.error ?? error} notice={notice} />
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : list.data.length === 0 ? (
        <Empty title={tr('لا توجد فواتير إلكترونية')} icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table">
            <thead>
              <tr>
                <th>{tr('المستند')}</th>
                <th>{tr('الوقت')}</th>
                <th>{tr('الحالة')}</th>
                <th>{tr('التفاصيل')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.map((d) => (
                <tr key={d.id}>
                  <td className="t-num">
                    <DocumentName doc={d} />
                  </td>
                  <td className="t-num">{formatDateTime(d.createdAt)}</td>
                  <td>
                    <EStatusBadge status={d.status} />
                  </td>
                  <td>
                    <Problems list={d.problems} />
                  </td>
                  <td>
                    <div className="t-row">
                      {d.status === 'pending' || d.status === 'blocked' ? null : (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          onClick={() => void run(() => downloadFile(system, d.id))}
                        >
                          {system.file}
                        </button>
                      )}
                      {send && canRetry(d.status, d.problems) ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          onClick={() => void retry(`/${d.id}`)}
                        >
                          {tr('إعادة الإرسال')}
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function Calls({ system }: { system: TaxSystem }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>{tr('سجل الاتصال')}</b>
        <button
          type="button"
          className="t-btn t-btn-ghost t-btn-sm t-push"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? tr('إخفاء') : tr('عرض آخر 50 اتصالًا')}
        </button>
      </div>
      {open ? <CallTable system={system} /> : null}
    </section>
  );
}

function CallTable({ system }: { system: TaxSystem }) {
  const list = useLoad(() => api<CallRow[]>(`${system.base}/calls`), 'calls');
  if (!list.data) return list.error ? <Alert tone="bad" title={list.error} /> : <Loading />;
  if (list.data.length === 0) return <Empty title={tr('لا توجد اتصالات بعد')} icon="info" />;
  return (
    <div className="t-tablewrap">
      <table className="t-table">
        <thead>
          <tr>
            <th>{tr('الوقت')}</th>
            <th>{tr('العملية')}</th>
            <th>{tr('المستند')}</th>
            <th>{tr('النتيجة')}</th>
            <th className="n">{tr('المدة (ث)')}</th>
          </tr>
        </thead>
        <tbody>
          {list.data.map((c) => (
            <tr key={c.id}>
              <td className="t-num">{formatDateTime(c.at)}</td>
              <td>{tr(OPERATION[c.operation] ?? c.operation)}</td>
              <td className="t-num">{c.reference ?? ''}</td>
              <td>
                <span className={`t-badge ${OUTCOME[c.outcome].tone}`}>
                  {tr(OUTCOME[c.outcome].text)}
                </span>
                {c.httpStatus ? <span className="t-sub t-num">{c.httpStatus}</span> : null}
              </td>
              <td className="n t-num">{(c.durationMs / 1000).toFixed(1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
