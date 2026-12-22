'use client';

import { api } from '../../lib/api';
import { problemText, type Problem } from '../../lib/messages/e-invoicing';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Messages, useAction } from '../sales/common';
import { canRetry, E_STATUS, ENVIRONMENT, type EInvoice, type EInvoiceStatus } from './data';

export function EStatusBadge({ status }: { status: EInvoiceStatus }) {
  const s = E_STATUS[status];
  return <span className={`t-badge ${s.tone}`}>{s.text}</span>;
}

export function Problems({ list }: { list: Problem[] }) {
  if (list.length === 0) return null;
  return (
    <ul style={{ margin: 0, paddingInlineStart: 20 }}>
      {list.map((p, i) => (
        <li key={i}>{problemText(p)}</li>
      ))}
    </ul>
  );
}

/** Saves the signed file. It is never opened as a page. */
export async function downloadFile(id: string): Promise<void> {
  const f = await api<{ name: string; xml: string }>(`/v1/e-invoicing/documents/${id}/file`);
  const url = URL.createObjectURL(new Blob([f.xml], { type: 'application/xml' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${f.name}.xml`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Under a posted invoice or credit note: where its e-invoice stands. */
export function EInvoicePanel({
  eInvoice: e,
  onChanged,
}: {
  eInvoice: EInvoice | null | undefined;
  onChanged: () => void;
}) {
  const { access } = useSession();
  const { busy, error, notice, run } = useAction();
  if (!e) return null;

  async function retry(id: string) {
    const ok = await run(async () => {
      await api(`/v1/e-invoicing/documents/${id}/retry`, { method: 'POST' });
      return 'سيُعاد إرسالها خلال لحظات. حدّث الصفحة لمعرفة النتيجة.';
    });
    if (ok) onChanged();
  }

  const accepted = e.status === 'cleared' || e.status === 'reported';
  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>الفاتورة الإلكترونية</b>
        <EStatusBadge status={e.status} />
        {e.simplified === null ? null : (
          <span className="t-muted">{e.simplified ? 'مبسطة' : 'ضريبية'}</span>
        )}
        {e.environment && e.environment !== 'production' ? (
          <span className="t-badge is-warn">{ENVIRONMENT[e.environment]}</span>
        ) : null}
        <div className="t-row t-push">
          {e.simplified !== null && can(access, 'e_invoicing.documents.view') ? (
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              disabled={busy}
              onClick={() => void run(() => downloadFile(e.id))}
            >
              تنزيل XML
            </button>
          ) : null}
          {canRetry(e.status) && can(access, 'e_invoicing.documents.send') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-sm"
              disabled={busy}
              onClick={() => void retry(e.id)}
            >
              إعادة الإرسال
            </button>
          ) : null}
        </div>
      </div>
      {error || notice || e.problems.length ? (
        <div className="t-panel-b">
          <Messages error={error} notice={notice} />
          {accepted && e.problems.length ? <p className="t-muted">ملاحظات من الهيئة:</p> : null}
          <Problems list={e.problems} />
        </div>
      ) : null}
    </section>
  );
}
