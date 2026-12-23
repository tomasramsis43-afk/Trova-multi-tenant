'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { HeldPaymentDialog } from '../../../components/purchases/held-payment';
import { Alert, Dialog, Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { formatAmount, formatDateTime } from '../../../lib/format';
import { DOC_TYPE } from '../../../lib/labels';
import { useSession } from '../../../lib/session';
import type { ApprovalDetail, ApprovalRequest } from '../../../lib/types';
import { tr } from '../../../lib/i18n';

function docLink(r: ApprovalRequest): string | null {
  if (r.docType === 'accounting.journal') return `/accounting/journal/${r.docId}`;
  if (r.docType === 'payroll.run') return `/payroll/runs/${r.docId}`;
  return null;
}

export default function ApprovalsPage() {
  const { access } = useSession();
  const [items, setItems] = useState<ApprovalRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<{
    request: ApprovalRequest;
    decision: 'approve' | 'reject';
  } | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<ApprovalDetail | null>(null);
  const [payment, setPayment] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await api<ApprovalRequest[]>('/v1/approvals/inbox'));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function openDetail(id: string) {
    try {
      setDetail(await api<ApprovalDetail>(`/v1/approvals/requests/${id}`));
    } catch (err) {
      setError(messageFor(err));
    }
  }

  async function decide() {
    if (!deciding) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/approvals/requests/${deciding.request.id}/${deciding.decision}`, {
        method: 'POST',
        body: comment.trim() ? { comment: comment.trim() } : {},
      });
      setDeciding(null);
      setComment('');
      await load();
    } catch (err) {
      setDeciding(null);
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const rejecting = deciding?.decision === 'reject';

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('صندوق الموافقات')}</h1>
          <p className="t-muted">{items ? tr('{n} بانتظار قرارك', { n: items.length }) : ' '}</p>
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-secondary" href="/approvals/delegations">
            {tr('تفويض الموافقات')}
          </Link>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!items ? (
          <Loading />
        ) : items.length === 0 ? (
          <Empty title={tr('لا توجد طلبات بانتظار قرارك')} />
        ) : (
          <ul className="t-list">
            {items.map((r) => {
              const link = docLink(r);
              return (
                <li key={r.id} className="t-list-row">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700 }}>{tr(DOC_TYPE[r.docType] ?? r.docType)}</div>
                    <div className="t-muted t-num" style={{ fontSize: 13 }}>
                      {r.facts.amount
                        ? `${formatAmount(r.facts.amount)} ${r.facts.currency ?? access.company.baseCurrency}`
                        : ''}
                      {tr(' · المرحلة {current} من {total}', {
                        current: r.currentLevel,
                        total: r.levels.length,
                      })}
                    </div>
                  </div>
                  <div className="t-row">
                    {link ? (
                      <Link className="t-btn t-btn-ghost t-btn-sm" href={link}>
                        {tr('فتح المستند')}
                      </Link>
                    ) : null}
                    {r.docType === 'payments.payment' ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() => setPayment(r.docId)}
                      >
                        {tr('تفاصيل السند')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => openDetail(r.id)}
                    >
                      {tr('السجل')}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-danger-quiet t-btn-sm"
                      onClick={() => setDeciding({ request: r, decision: 'reject' })}
                    >
                      {tr('رفض')}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-primary t-btn-sm"
                      onClick={() => setDeciding({ request: r, decision: 'approve' })}
                    >
                      {tr('اعتماد', undefined, 'action')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {payment ? <HeldPaymentDialog id={payment} onClose={() => setPayment(null)} /> : null}
      {deciding ? (
        <Dialog
          title={rejecting ? tr('رفض الطلب') : tr('اعتماد الطلب')}
          onClose={() => setDeciding(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setDeciding(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="button"
                className={`t-btn ${rejecting ? 't-btn-danger' : 't-btn-primary'}`}
                onClick={decide}
                disabled={busy || (rejecting && !comment.trim())}
              >
                {rejecting ? tr('رفض') : tr('اعتماد', undefined, 'action')}
              </button>
            </>
          }
        >
          <div className="t-field">
            <label className="t-label" htmlFor="dc">
              {rejecting ? tr('سبب الرفض') : tr('ملاحظة (اختياري)')}
            </label>
            <textarea
              id="dc"
              className="t-textarea"
              rows={3}
              maxLength={1000}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </div>
        </Dialog>
      ) : null}
      {detail ? (
        <Dialog
          title={tr('سجل القرارات')}
          wide
          onClose={() => setDetail(null)}
          footer={
            <button type="button" className="t-btn t-btn-secondary" onClick={() => setDetail(null)}>
              {tr('إغلاق')}
            </button>
          }
        >
          {detail.actions.length === 0 ? (
            <p className="t-muted">{tr('لم يُتخذ قرار بعد.')}</p>
          ) : (
            <ul className="t-list">
              {detail.actions.map((a, i) => (
                <li key={i} className="t-list-row">
                  <span className={`t-badge ${a.decision === 'approve' ? 'is-ok' : 'is-bad'}`}>
                    {a.decision === 'approve'
                      ? tr('اعتماد', undefined, 'decision')
                      : tr('رفض', undefined, 'decision')}
                  </span>
                  <div style={{ flex: 1 }}>
                    <div>{a.comment ?? ''}</div>
                    <div className="t-faint t-num" style={{ fontSize: 12 }}>
                      {tr('المرحلة {level}', { level: a.level })} · {formatDateTime(a.at)}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      ) : null}
    </>
  );
}
